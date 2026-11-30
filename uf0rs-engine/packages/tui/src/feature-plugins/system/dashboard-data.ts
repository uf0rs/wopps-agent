import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { filetype } from "../../util/filetype"

/** One row of `git log`, split on the unit separator so bodies may span lines. */
export type Commit = {
  readonly hash: string
  readonly short: string
  readonly author: string
  readonly date: string
  readonly subject: string
  readonly body: string
}

export type GitActivity = {
  readonly available: boolean
  readonly totalCommits: number
  readonly branches: readonly string[]
  readonly tags: readonly string[]
  readonly recent: readonly Commit[]
  readonly timeline: readonly { readonly day: string; readonly commits: number }[]
}

export type AiContribution = {
  readonly available: boolean
  readonly total: number
  readonly attributed: number
  readonly percent: number
  readonly agents: readonly string[]
  readonly commits: readonly Commit[]
}

export type AuthorActivity = {
  readonly author: string
  readonly commits: number
  readonly percent: number
}

export type LiveDevelopment = {
  readonly available: boolean
  readonly authors: readonly AuthorActivity[]
  readonly lastCommitAt: string
  readonly hoursSince: number
  readonly last7Days: number
  readonly last30Days: number
  readonly perActiveDay: number
  readonly activeDays: number
}

export type ChangedFile = {
  readonly file: string
  readonly status: "added" | "deleted" | "modified"
  readonly staged: boolean
}

export type CodeExplorer = {
  readonly available: boolean
  readonly changed: readonly ChangedFile[]
  readonly fragment?: { readonly file: string; readonly filetype: string; readonly content: string }
}

export type ShaderStage = {
  readonly key: "source" | "spirv" | "vulkan"
  readonly count: number
  readonly files: readonly string[]
}

export type ShaderPipeline = {
  readonly available: boolean
  /** Filled from a real scan; a project without shaders reports zeros rather than a mock. */
  readonly stages: readonly ShaderStage[]
}

export type ProjectComponent = {
  readonly name: string
  readonly sourceFiles: number
  readonly testFiles: number
  readonly coverage: number
}

export type ProgressTracker = {
  readonly available: boolean
  readonly components: readonly ProjectComponent[]
  readonly modulesProcessed: number
  readonly testCoverage: number
  readonly shaderCoverage: number
  readonly shadersFound: number
}

export type RepositoryStatus = {
  readonly available: boolean
  readonly branch: string
  readonly upstream: string
  readonly ahead: number
  readonly behind: number
  readonly changed: number
  readonly recent: readonly Commit[]
}

export type TestRun = {
  readonly state: "idle" | "running" | "passed" | "failed" | "unavailable"
  readonly command: string
  readonly summary: string
  readonly ranAt: number
}

export type DashboardSnapshot = {
  readonly git: GitActivity
  readonly ai: AiContribution
  readonly live: LiveDevelopment
  readonly code: CodeExplorer
  readonly shaders: ShaderPipeline
  readonly progress: ProgressTracker
  readonly status: RepositoryStatus
}

const UNIT = "\x1f"
const RECORD = "\x1e"
const DAY_MS = 86_400_000

/** Runs git in `cwd` and rejects with git's stderr so callers can fall back to `available: false`. */
const git = (cwd: string, args: readonly string[]) =>
  new Promise<string>((resolve, reject) => {
    const child = spawn("git", [...args], { cwd, windowsHide: true })
    let out = ""
    let err = ""
    child.stdout.on("data", (chunk) => (out += chunk))
    child.stderr.on("data", (chunk) => (err += chunk))
    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) return resolve(out)
      reject(new Error(err.trim() || `git exited with ${code}`))
    })
  })

const lines = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)

const day = (date: string) => date.slice(0, 10)

const percent = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 100))

async function readCommits(cwd: string): Promise<Commit[]> {
  const raw = await git(cwd, [
    "log",
    "-n",
    "1000",
    "--date=iso-strict",
    `--pretty=format:%H${UNIT}%h${UNIT}%an${UNIT}%aI${UNIT}%s${UNIT}%b${RECORD}`,
  ])
  return raw
    .split(RECORD)
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [hash = "", short = "", author = "", date = "", subject = "", body = ""] = record.split(UNIT)
      return { hash, short, author, date, subject, body }
    })
    .filter((commit) => commit.hash !== "")
}

const AI_TRAILER = /^\s*co-authored-by:\s*(.+)$/gim
const AI_GENERATED = /generated with\s*\[?([^\]\n]+)/i
const AI_NAME = /claude|anthropic|copilot|chatgpt|openai|gpt|gemini|cursor|codex|devin|wopps|uf0rs|assistant|bot/i

/** Names the commit itself credits with AI participation, read only from its own trailers. */
export function aiAgents(commit: Commit): string[] {
  const found = new Set<string>()
  for (const match of commit.body.matchAll(AI_TRAILER)) {
    const who = match[1]?.trim()
    if (who && AI_NAME.test(who)) found.add(who)
  }
  const generated = commit.body.match(AI_GENERATED)
  if (generated?.[1]) found.add(generated[1].trim())
  return [...found]
}

function activity(commits: readonly Commit[]): GitActivity {
  if (commits.length === 0) {
    return { available: false, totalCommits: 0, branches: [], tags: [], recent: [], timeline: [] }
  }
  const perDay = new Map<string, number>()
  for (const commit of commits) {
    const key = day(commit.date)
    perDay.set(key, (perDay.get(key) ?? 0) + 1)
  }
  return {
    available: true,
    totalCommits: commits.length,
    branches: [],
    tags: [],
    recent: commits.slice(0, 8),
    timeline: [...perDay].map(([date, count]) => ({ day: date, commits: count })).slice(0, 30),
  }
}

function contribution(commits: readonly Commit[]): AiContribution {
  const agents = new Set<string>()
  const matched = commits.filter((commit) => {
    const found = aiAgents(commit)
    for (const name of found) agents.add(name)
    return found.length > 0
  })
  return {
    available: commits.length > 0,
    total: commits.length,
    attributed: matched.length,
    percent: percent(matched.length, commits.length),
    agents: [...agents],
    commits: matched.slice(0, 5),
  }
}

function development(commits: readonly Commit[]): LiveDevelopment {
  const empty: LiveDevelopment = {
    available: false,
    authors: [],
    lastCommitAt: "",
    hoursSince: 0,
    last7Days: 0,
    last30Days: 0,
    perActiveDay: 0,
    activeDays: 0,
  }
  if (commits.length === 0) return empty
  const byAuthor = new Map<string, number>()
  const perDay = new Map<string, number>()
  for (const commit of commits) {
    byAuthor.set(commit.author, (byAuthor.get(commit.author) ?? 0) + 1)
    const key = day(commit.date)
    perDay.set(key, (perDay.get(key) ?? 0) + 1)
  }
  const now = Date.now()
  const since = (days: number) =>
    [...perDay].filter(([date]) => Date.parse(`${date}T00:00:00Z`) >= now - days * DAY_MS).reduce((sum, [, n]) => sum + n, 0)
  const newest = commits.reduce((latest, commit) => (commit.date > latest ? commit.date : latest), commits[0]!.date)
  const last30Days = since(30)
  return {
    available: true,
    authors: [...byAuthor]
      .map(([author, count]) => ({ author, commits: count, percent: percent(count, commits.length) }))
      .sort((a, b) => b.commits - a.commits),
    lastCommitAt: newest,
    hoursSince: Math.max(0, Math.round((now - Date.parse(newest)) / 3_600_000)),
    last7Days: since(7),
    last30Days,
    perActiveDay: perDay.size === 0 ? 0 : Math.round((last30Days / perDay.size) * 10) / 10,
    activeDays: perDay.size,
  }
}

const STATUS_MAP: Record<string, ChangedFile["status"]> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "modified",
  C: "added",
  "?": "added",
}

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|c|h|cpp|hpp|java|rb|php|swift|kt|cs|scala|ex|erl|lua|r|jl|sh|css|html|vue|svelte)$/i
const TEST_FILE = /\.(test|spec)\.[a-z]+$/i
const SHADER_SOURCE = new Set(["glsl", "vert", "frag", "comp", "tesc", "tese", "geom", "hlsl", "wgsl", "metal", "slang", "pssl", "sfx"])
const SKIP_TOP = new Set([".git", "node_modules", "dist", "build", "out", "target", "coverage", ".next", ".cache", "vendor"])
const FRAGMENT_LINES = 40

const extension = (file: string) => path.extname(file).slice(1).toLowerCase()

async function changedFiles(cwd: string): Promise<ChangedFile[]> {
  const raw = await git(cwd, ["status", "--porcelain"]).catch(() => "")
  return lines(raw)
    .map((line) => {
      const flag = line.slice(0, 2)
      return {
        file: line.slice(3).replace(/^"|"$/g, ""),
        status: STATUS_MAP[flag.trim().slice(-1)] ?? STATUS_MAP[flag[0] ?? ""] ?? "modified",
        staged: flag[0] !== " " && flag[0] !== "?",
      } satisfies ChangedFile
    })
    .slice(0, 30)
}

async function codeFragment(cwd: string): Promise<CodeExplorer["fragment"]> {
  const recent = await git(cwd, ["log", "-n", "40", "--name-only", "--pretty=format:"]).catch(() => "")
  const candidates = lines(recent).filter((file) => SOURCE_FILE.test(file))
  // Prefer ordinary sources: a test file is valid code, but a worse showcase.
  const candidate = candidates.find((file) => !TEST_FILE.test(file)) ?? candidates[0]
  if (!candidate) return undefined
  const root = path.resolve(cwd)
  const resolved = path.resolve(root, candidate)
  // `path.resolve` normalises `..`, so containment is checked after resolution.
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return undefined
  const text = await readFile(resolved, "utf8").catch(() => "")
  if (text === "") return undefined
  return {
    file: candidate,
    filetype: filetype(candidate),
    content: text.split("\n").slice(0, FRAGMENT_LINES).join("\n"),
  }
}

async function shaderPipeline(cwd: string): Promise<ShaderPipeline> {
  const tracked = await git(cwd, ["ls-files"]).catch(() => "")
  if (tracked === "") return { available: false, stages: [] }
  const files = lines(tracked)
  const sources = files.filter((file) => SHADER_SOURCE.has(extension(file)))
  const spirv = files.filter((file) => extension(file) === "spv")
  // `git grep -l` prints bare paths, so nothing has to be stripped from each line.
  const vulkan = await git(cwd, ["grep", "-il", "-e", "vulkan", "-e", "spir-v", "-e", "spirv"]).catch(() => "")
  return {
    available: true,
    stages: [
      { key: "source", count: sources.length, files: sources.slice(0, 6) },
      { key: "spirv", count: spirv.length, files: spirv.slice(0, 6) },
      { key: "vulkan", count: lines(vulkan).length, files: lines(vulkan).slice(0, 6) },
    ],
  }
}

function progress(files: readonly string[], shaders: ShaderPipeline): ProgressTracker {
  const empty: ProgressTracker = {
    available: false,
    components: [],
    modulesProcessed: 0,
    testCoverage: 0,
    shaderCoverage: 0,
    shadersFound: 0,
  }
  if (files.length === 0) return empty
  const sources = files.filter((file) => SOURCE_FILE.test(file) && !TEST_FILE.test(file))
  const tests = files.filter((file) => TEST_FILE.test(file))
  const byComponent = new Map<string, { source: number; test: number }>()
  const grow = (file: string, key: "source" | "test") => {
    // Root-level files share one component instead of each becoming its own.
    const slash = file.indexOf("/")
    const name = slash === -1 ? "(root)" : file.slice(0, slash)
    if (SKIP_TOP.has(name)) return
    const entry = byComponent.get(name) ?? { source: 0, test: 0 }
    entry[key] += 1
    byComponent.set(name, entry)
  }
  for (const file of sources) grow(file, "source")
  for (const file of tests) grow(file, "test")
  const found = shaders.stages.find((stage) => stage.key === "source")?.count ?? 0
  const compiled = shaders.stages.find((stage) => stage.key === "spirv")?.count ?? 0
  return {
    available: true,
    components: [...byComponent]
      .map(([name, entry]) => ({ name, sourceFiles: entry.source, testFiles: entry.test, coverage: percent(entry.test, entry.source) }))
      .filter((component) => component.sourceFiles > 0)
      .sort((a, b) => b.sourceFiles - a.sourceFiles)
      .slice(0, 12),
    modulesProcessed: sources.length,
    testCoverage: percent(tests.length, sources.length),
    shaderCoverage: percent(compiled, found),
    shadersFound: found,
  }
}

async function repositoryStatus(cwd: string, commits: readonly Commit[]): Promise<RepositoryStatus> {
  const empty: RepositoryStatus = {
    available: false,
    branch: "",
    upstream: "",
    ahead: 0,
    behind: 0,
    changed: 0,
    recent: [],
  }
  const branch = await git(cwd, ["branch", "--show-current"]).catch(() => "")
  if (branch.trim() === "") return empty
  const [upstream, counts, status] = await Promise.all([
    git(cwd, ["rev-parse", "--abbrev-ref", "@{upstream}"]).catch(() => ""),
    git(cwd, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]).catch(() => ""),
    git(cwd, ["status", "--porcelain"]).catch(() => ""),
  ])
  const [behind = "0", ahead = "0"] = counts.trim().split(/\s+/)
  return {
    available: true,
    branch: branch.trim(),
    upstream: upstream.trim(),
    ahead: Number.parseInt(ahead, 10) || 0,
    behind: Number.parseInt(behind, 10) || 0,
    changed: lines(status).length,
    recent: commits.slice(0, 5),
  }
}

/** Collects every panel's data in one pass over the log, so refreshes do not read it twice. */
export async function collectSnapshot(cwd: string): Promise<DashboardSnapshot> {
  const commits = await readCommits(cwd).catch(() => [] as Commit[])
  const [branches, tags, code, shaders, files] = await Promise.all([
    git(cwd, ["branch", "--format=%(refname:short)"]).catch(() => ""),
    git(cwd, ["tag", "--sort=-creatordate"]).catch(() => ""),
    (async () => ({ changed: await changedFiles(cwd), fragment: await codeFragment(cwd) }))(),
    shaderPipeline(cwd),
    git(cwd, ["ls-files"]).catch(() => ""),
  ])
  const gitActivity = activity(commits)
  return {
    git: { ...gitActivity, branches: lines(branches), tags: lines(tags) },
    ai: contribution(commits),
    live: development(commits),
    code: { available: commits.length > 0 || code.changed.length > 0, ...code },
    shaders,
    progress: progress(lines(files), shaders),
    status: await repositoryStatus(cwd, commits),
  }
}

/** Runs the test script the project itself declares, so the command is never guessed. */
export function testCommand(cwd: string): Promise<string> {
  return readFile(path.join(cwd, "package.json"), "utf8")
    .then((raw) => (JSON.parse(raw) as { scripts?: Record<string, string> }).scripts?.test ?? "")
    .catch(() => "")
}

/** Runs the project's own tests on demand; the panel reports the real exit code, never a guess. */
export function runTests(cwd: string, command: string): Promise<TestRun> {
  const started = Date.now()
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true })
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.stderr.on("data", (chunk) => (output += chunk))
    child.on("error", () =>
      resolve({ state: "unavailable", command, summary: "Could not start the test command", ranAt: started }),
    )
    child.on("close", (code) =>
      resolve({
        state: code === 0 ? "passed" : "failed",
        command,
        summary: output.split("\n").filter(Boolean).slice(-6).join("\n") || `exit ${code}`,
        ranAt: started,
      }),
    )
  })
}
