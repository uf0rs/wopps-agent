import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { aiAgents, collectSnapshot, testCommand } from "../src/feature-plugins/system/dashboard-data"

const AI_BODY = "Fix the parser.\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n"
const HUMAN_BODY = "Fix the parser.\n"

async function git(cwd: string, ...args: string[]) {
  const child = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (child.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${child.stderr.toString()}`)
  return child.stdout.toString().trim()
}

/** Builds a repository whose commits carry a known mix of AI and human attribution. */
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "wopps-dashboard-"))
  await git(dir, "init", "-q")
  await git(dir, "config", "user.email", "dev@example.com")
  await git(dir, "config", "user.name", "dev")
  await git(dir, "config", "commit.gpgsign", "false")
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }))
  await writeFile(path.join(dir, "app.ts"), "export const answer = 42\n")
  await git(dir, "add", ".")
  await git(dir, "commit", "-q", "-m", "first", "-m", HUMAN_BODY)
  await writeFile(path.join(dir, "app.ts"), "export const answer = 43\n")
  await git(dir, "add", ".")
  await git(dir, "commit", "-q", "-m", "second", "-m", AI_BODY)
  await writeFile(path.join(dir, "app.test.ts"), "import assert from 'node:assert'\n")
  await git(dir, "add", ".")
  await git(dir, "commit", "-q", "-m", "third", "-m", HUMAN_BODY)
  return dir
}

describe("dashboard data", () => {
  test("reads real commits, branches and the timeline from git", async () => {
    const dir = await fixture()
    try {
      const snapshot = await collectSnapshot(dir)
      expect(snapshot.git.available).toBe(true)
      expect(snapshot.git.totalCommits).toBe(3)
      expect(snapshot.git.branches).toContain(await git(dir, "branch", "--show-current"))
      expect(snapshot.git.recent[0]?.subject).toBe("third")
      // The timeline is keyed by real commit dates, not invented buckets.
      expect(snapshot.git.timeline.reduce((sum, day) => sum + day.commits, 0)).toBe(3)
      expect(snapshot.status.available).toBe(true)
      expect(snapshot.status.branch).toBe(await git(dir, "branch", "--show-current"))
      expect(snapshot.status.changed).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("counts only commits that carry an AI trailer", async () => {
    const dir = await fixture()
    try {
      const snapshot = await collectSnapshot(dir)
      expect(snapshot.ai.total).toBe(3)
      expect(snapshot.ai.attributed).toBe(1)
      expect(snapshot.ai.percent).toBe(33)
      expect(snapshot.ai.agents.join()).toContain("Claude")
      expect(snapshot.ai.commits[0]?.subject).toBe("second")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("reads activity and authors from the real history", async () => {
    const dir = await fixture()
    try {
      const snapshot = await collectSnapshot(dir)
      expect(snapshot.live.available).toBe(true)
      expect(snapshot.live.authors).toEqual([{ author: "dev", commits: 3, percent: 100 }])
      expect(snapshot.live.activeDays).toBeGreaterThan(0)
      expect(snapshot.live.last30Days).toBe(3)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("reports a clean tree and a real source fragment", async () => {
    const dir = await fixture()
    try {
      const snapshot = await collectSnapshot(dir)
      expect(snapshot.code.changed).toEqual([])
      expect(snapshot.code.fragment?.file).toBe("app.ts")
      expect(snapshot.code.fragment?.content).toContain("answer")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("scans shaders instead of inventing pipeline numbers", async () => {
    const dir = await fixture()
    try {
      const snapshot = await collectSnapshot(dir)
      // No shader files exist here, so every stage must read zero.
      expect(snapshot.shaders.available).toBe(true)
      expect(snapshot.shaders.stages.map((stage) => stage.count)).toEqual([0, 0, 0])
      expect(snapshot.progress.shadersFound).toBe(0)
      expect(snapshot.progress.shaderCoverage).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("counts real modules and test presence per component", async () => {
    const dir = await fixture()
    try {
      const snapshot = await collectSnapshot(dir)
      expect(snapshot.progress.available).toBe(true)
      // Test files are counted as tests, not as modules to be tested.
      expect(snapshot.progress.modulesProcessed).toBe(1)
      expect(snapshot.progress.testCoverage).toBe(100)
      const component = snapshot.progress.components.find((entry) => entry.name === "(root)")
      expect(component).toBeDefined()
      expect(component?.sourceFiles).toBe(1)
      expect(component?.testFiles).toBe(1)
      expect(component?.coverage).toBe(100)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("detects AI attribution from trailers and generation notes only", () => {
    const base = { hash: "h", short: "h", author: "dev", date: "2026-01-01T00:00:00+00:00", subject: "s", body: "" }
    expect(aiAgents({ ...base, body: AI_BODY })).toEqual(["Claude <noreply@anthropic.com>"])
    expect(aiAgents({ ...base, body: HUMAN_BODY })).toEqual([])
    expect(aiAgents({ ...base, body: "Generated with [Claude Code]" })).toEqual(["Claude Code"])
    // A human co-author must not be counted as AI participation.
    expect(aiAgents({ ...base, body: "Co-Authored-By: Alice <alice@example.com>" })).toEqual([])
  })

  test("reports a missing repository rather than fabricating data", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "wopps-dashboard-empty-"))
    try {
      const snapshot = await collectSnapshot(dir)
      expect(snapshot.git.available).toBe(false)
      expect(snapshot.status.available).toBe(false)
      expect(snapshot.ai.attributed).toBe(0)
      expect(snapshot.shaders.available).toBe(false)
      expect(snapshot.progress.available).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("reads the test script the project declares", async () => {
    const dir = await fixture()
    try {
      expect(await testCommand(dir)).toBe("node --test")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
