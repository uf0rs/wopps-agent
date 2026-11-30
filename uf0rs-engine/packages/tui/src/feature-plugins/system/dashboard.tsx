/** @jsxImportSource @opentui/solid */
import { Plugin } from "@uf0rs/plugin/tui"
import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createResource, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { useTheme, useThemes } from "../../context/theme"
import { t } from "../../i18n"
import {
  collectSnapshot,
  runTests,
  testCommand,
  type Commit,
  type DashboardSnapshot,
  type TestRun,
} from "./dashboard-data"

type Section = "git" | "ai" | "live" | "code" | "shaders" | "progress" | "status"

const SECTIONS: readonly Section[] = ["git", "ai", "live", "code", "shaders", "progress", "status"]
const REFRESH_MS = 15_000
const BAR_WIDTH = 24

const SECTION_TITLE: Record<Section, string> = {
  git: "Git Activity",
  ai: "AI Contribution",
  live: "Live Development",
  code: "Code Explorer",
  shaders: "Shader Pipeline",
  progress: "Progress Tracker",
  status: "Repository Status",
}

const STAGE_TITLE: Record<string, string> = {
  source: "PS5 Shader source",
  spirv: "SPIR-V",
  vulkan: "Vulkan",
}

/** A meter of exactly `BAR_WIDTH` cells, so rows stay aligned across sections. */
function meter(value: number): string {
  const filled = Math.max(0, Math.min(BAR_WIDTH, Math.round((value / 100) * BAR_WIDTH)))
  return "█".repeat(filled) + "░".repeat(BAR_WIDTH - filled)
}

function Heading(props: { label: string }) {
  const theme = useTheme()
  return (
    <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
      {props.label}
    </text>
  )
}

function Muted(props: { children: string }) {
  const theme = useTheme()
  return <text fg={theme.text.muted}>{props.children}</text>
}

function Row(props: { label: string; value: string }) {
  const theme = useTheme()
  return (
    <box flexDirection="row" justifyContent="space-between">
      <text fg={theme.text.muted}>{props.label}</text>
      <text fg={theme.text.base}>{props.value}</text>
    </box>
  )
}

function Notice(props: { message: string }) {
  const theme = useTheme()
  return <text fg={theme.text.muted}>{t(props.message)}</text>
}

function CommitLine(props: { commit: Commit }) {
  const theme = useTheme()
  return (
    <box flexDirection="row" gap={1}>
      <text fg={theme.text.muted}>{props.commit.short}</text>
      <text fg={theme.text.base}>{props.commit.subject}</text>
      <text fg={theme.text.muted}>{props.commit.author}</text>
    </box>
  )
}

function GitSection(props: { data: DashboardSnapshot }) {
  const theme = useTheme()
  const peak = () => Math.max(1, ...props.data.git.timeline.map((entry) => entry.commits))
  return (
    <box flexDirection="column" gap={1}>
      <Heading label={t("Git Activity")} />
      <Show when={props.data.git.available} fallback={<Notice message="No git history in this folder." />}>
        <box flexDirection="column" gap={1}>
          <Row label={t("Total commits")} value={String(props.data.git.totalCommits)} />
          <Row label={t("Branches")} value={props.data.git.branches.join(", ") || t("none")} />
          <Row label={t("Tags")} value={String(props.data.git.tags.length)} />
          <Muted>{t("Commit timeline")}</Muted>
          <box flexDirection="column">
            <For each={props.data.git.timeline.slice(0, 14)}>
              {(entry) => (
                <box flexDirection="row" gap={1}>
                  <text fg={theme.text.muted}>{entry.day}</text>
                  <text fg={theme.categorical[0][200]}>
                    {"█".repeat(Math.max(1, Math.round((entry.commits / peak()) * BAR_WIDTH)))}
                  </text>
                  <text fg={theme.text.base}>{String(entry.commits)}</text>
                </box>
              )}
            </For>
          </box>
          <Muted>{t("Latest commits")}</Muted>
          <For each={props.data.git.recent}>{(commit) => <CommitLine commit={commit} />}</For>
        </box>
      </Show>
    </box>
  )
}

function AiSection(props: { data: DashboardSnapshot }) {
  const theme = useTheme()
  const ai = props.data.ai
  return (
    <box flexDirection="column" gap={1}>
      <Heading label={t("AI Contribution")} />
      <Show when={ai.available} fallback={<Notice message="No git history in this folder." />}>
        <box flexDirection="column" gap={1}>
          <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
            {ai.percent}%
          </text>
          <text fg={theme.text.muted}>{meter(ai.percent)}</text>
          <Row label={t("AI-attributed commits")} value={`${ai.attributed} / ${ai.total}`} />
          <Switch>
            <Match when={ai.agents.length > 0}>
              <Row label={t("Credited agents")} value={ai.agents.join(", ")} />
            </Match>
            <Match when={ai.agents.length === 0}>
              <Notice message="No AI attribution found in commit trailers." />
            </Match>
          </Switch>
          <Show when={ai.commits.length > 0}>
            <Muted>{t("Attributed commits")}</Muted>
            <For each={ai.commits}>{(commit) => <CommitLine commit={commit} />}</For>
          </Show>
        </box>
      </Show>
    </box>
  )
}

function LiveSection(props: { data: DashboardSnapshot }) {
  const theme = useTheme()
  const live = props.data.live
  return (
    <box flexDirection="column" gap={1}>
      <Heading label={t("Live Development")} />
      <Show when={live.available} fallback={<Notice message="No git history in this folder." />}>
        <box flexDirection="column" gap={1}>
          <Row label={t("Commits last 7 days")} value={String(live.last7Days)} />
          <Row label={t("Commits last 30 days")} value={String(live.last30Days)} />
          <Row label={t("Active days")} value={String(live.activeDays)} />
          <Row label={t("Average per active day")} value={String(live.perActiveDay)} />
          <Row label={t("Hours since last commit")} value={String(live.hoursSince)} />
          <Muted>{t("Developers")}</Muted>
          <For each={live.authors}>
            {(author) => (
              <box flexDirection="row" gap={1}>
                <text fg={theme.text.base}>{author.author}</text>
                <text fg={theme.categorical[0][200]}>{meter(author.percent)}</text>
                <text fg={theme.text.muted}>{`${author.commits} · ${author.percent}%`}</text>
              </box>
            )}
          </For>
        </box>
      </Show>
    </box>
  )
}

const STATUS_LABEL: Record<string, string> = { added: "A", deleted: "D", modified: "M" }

function CodeSection(props: { data: DashboardSnapshot }) {
  const theme = useTheme()
  const syntax = useThemes().currentSyntax
  const code = props.data.code
  return (
    <box flexDirection="column" gap={1}>
      <Heading label={t("Code Explorer")} />
      <Switch>
        <Match when={code.changed.length > 0}>
          <Muted>{t("Changed files")}</Muted>
          <For each={code.changed.slice(0, 12)}>
            {(file) => (
              <box flexDirection="row" gap={1}>
                <text
                  fg={
                    file.status === "deleted"
                      ? theme.text.feedback.error.base
                      : file.status === "added"
                        ? theme.text.feedback.success.base
                        : theme.text.feedback.warning.base
                  }
                >
                  {STATUS_LABEL[file.status]}
                </text>
                <text fg={theme.text.base}>{file.file}</text>
              </box>
            )}
          </For>
        </Match>
        <Match when={code.changed.length === 0}>
          <Notice message="Working tree is clean." />
        </Match>
      </Switch>
      <Show when={code.fragment}>
        <box flexDirection="column" gap={1}>
          <Muted>{`${t("Source")} · ${code.fragment!.file}`}</Muted>
          <code
            filetype={code.fragment!.filetype}
            content={code.fragment!.content}
            fg={theme.text.base}
            syntaxStyle={syntax()}
            drawUnstyledText={false}
          />
        </box>
      </Show>
    </box>
  )
}

function ShaderSection(props: { data: DashboardSnapshot }) {
  const theme = useTheme()
  const shaders = props.data.shaders
  const found = () => shaders.stages.some((stage) => stage.count > 0)
  return (
    <box flexDirection="column" gap={1}>
      <Heading label={t("Shader Pipeline")} />
      <Show when={shaders.available} fallback={<Notice message="Shader pipeline is not scanned in this folder." />}>
        <box flexDirection="column" gap={1}>
          <For each={shaders.stages}>
            {(stage, index) => (
              <box flexDirection="column">
                <box flexDirection="row" gap={1}>
                  <text fg={stage.count > 0 ? theme.text.feedback.success.base : theme.text.muted}>
                    {stage.count > 0 ? "●" : "○"}
                  </text>
                  <text fg={stage.count > 0 ? theme.text.base : theme.text.muted}>
                    {`${index() + 1}. ${t(STAGE_TITLE[stage.key] ?? stage.key)}`}
                  </text>
                  <text fg={theme.text.muted}>{`${stage.count} ${t("files")}`}</text>
                </box>
                <For each={stage.files}>{(file) => <Muted>{`   ${file}`}</Muted>}</For>
                <Show when={index() < shaders.stages.length - 1}>
                  <Muted>{"   ↓"}</Muted>
                </Show>
              </box>
            )}
          </For>
          <Show
            when={found()}
            fallback={<Notice message="No shader sources found in this repository." />}
          >
            <Muted>{t("Stages are counted from files tracked by git.")}</Muted>
          </Show>
        </box>
      </Show>
    </box>
  )
}

function ProgressSection(props: { data: DashboardSnapshot }) {
  const theme = useTheme()
  const progress = props.data.progress
  return (
    <box flexDirection="column" gap={1}>
      <Heading label={t("Progress Tracker")} />
      <Show when={progress.available} fallback={<Notice message="No tracked source files in this folder." />}>
        <box flexDirection="column" gap={1}>
          <Row label={t("Modules processed")} value={String(progress.modulesProcessed)} />
          <Row label={t("Test coverage")} value={`${progress.testCoverage}%`} />
          <text fg={theme.text.muted}>{meter(progress.testCoverage)}</text>
          <Show
            when={progress.shadersFound > 0}
            fallback={<Muted>{t("No shaders to cover.")}</Muted>}
          >
            <Row label={t("Shader coverage")} value={`${progress.shaderCoverage}%`} />
            <text fg={theme.text.muted}>{meter(progress.shaderCoverage)}</text>
          </Show>
          <Muted>{t("Component readiness (tested source files)")}</Muted>
          <For each={progress.components}>
            {(component) => (
              <box flexDirection="row" gap={1}>
                <text fg={theme.text.base}>{component.name}</text>
                <text fg={component.coverage >= 50 ? theme.text.feedback.success.base : theme.text.muted}>
                  {meter(component.coverage)}
                </text>
                <text fg={theme.text.muted}>{`${component.coverage}%`}</text>
              </box>
            )}
          </For>
        </box>
      </Show>
    </box>
  )
}

const TEST_STATE: Record<TestRun["state"], string> = {
  idle: "not run",
  running: "running…",
  passed: "passed",
  failed: "failed",
  unavailable: "unavailable",
}

function StatusSection(props: { data: DashboardSnapshot; tests: TestRun }) {
  const theme = useTheme()
  const status = props.data.status
  const stateColor = () => {
    if (props.tests.state === "passed") return theme.text.feedback.success.base
    if (props.tests.state === "failed") return theme.text.feedback.error.base
    return theme.text.muted
  }
  return (
    <box flexDirection="column" gap={1}>
      <Heading label={t("Repository Status")} />
      <Show when={status.available} fallback={<Notice message="Not a git repository." />}>
        <box flexDirection="column" gap={1}>
          <Row label={t("Branch")} value={status.branch} />
          <Show when={status.upstream}>
            <Row label={t("Upstream")} value={status.upstream} />
          </Show>
          <Show when={status.ahead + status.behind > 0}>
            <Row label={t("Ahead / behind")} value={`${status.ahead} / ${status.behind}`} />
          </Show>
          <Row label={t("Changed files")} value={String(status.changed)} />
          <Show when={status.changed > 0}>
            <Muted>{t("Uncommitted changes are not counted as commits.")}</Muted>
          </Show>
          <Muted>{t("Latest commits")}</Muted>
          <For each={status.recent}>{(commit) => <CommitLine commit={commit} />}</For>
        </box>
      </Show>
      <box flexDirection="column" gap={1}>
        <Row label={t("Tests")} value={t(TEST_STATE[props.tests.state])} />
        <Show when={props.tests.summary}>
          <text fg={stateColor()}>{props.tests.summary}</text>
        </Show>
        <Muted>{t("Press t to run the project's own test script.")}</Muted>
      </box>
    </box>
  )
}

function DashboardPage(props: { context: Plugin.Context; onClose: () => void }) {
  const dimensions = useTerminalDimensions()
  const theme = useTheme()
  const directory = () => props.context.location?.directory ?? props.context.data.location.default().directory
  const [section, setSection] = createSignal<Section>("git")
  const [tick, setTick] = createSignal(0)
  const [tests, setTests] = createSignal<TestRun>({ state: "idle", command: "", summary: "", ranAt: 0 })
  const [snapshot] = createResource(tick, () => collectSnapshot(directory()))
  const [testScript] = createResource(directory, (cwd) => testCommand(cwd))
  const width = () => Math.max(24, dimensions().width - 4)

  // The interval lives with the component and stops as soon as the panel closes.
  createEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), REFRESH_MS)
    onCleanup(() => clearInterval(timer))
  })

  const runTestsNow = () => {
    const script = testScript()
    if (!script) {
      setTests({ state: "unavailable", command: "", summary: t("No test script in package.json"), ranAt: Date.now() })
      return
    }
    setTests({ state: "running", command: script, summary: "", ranAt: Date.now() })
    void runTests(directory(), script).then((result) => setTests(result))
  }

  const move = (delta: number) => {
    const index = SECTIONS.indexOf(section())
    setSection(SECTIONS[(index + delta + SECTIONS.length) % SECTIONS.length]!)
  }

  props.context.keymap.layer(() => ({
    commands: [
      { bind: "escape", title: t("back"), run: props.onClose },
      { bind: "left", title: t("Previous section"), group: t("Dashboard"), run: () => move(-1) },
      { bind: "right", title: t("Next section"), group: t("Dashboard"), run: () => move(1) },
      { bind: "r", title: t("Refresh"), group: t("Dashboard"), run: () => setTick((value) => value + 1) },
      { bind: "t", title: t("Run tests"), group: t("Dashboard"), run: runTestsNow },
      ...SECTIONS.map((name, index) => ({
        bind: `${index + 1}`,
        title: t(SECTION_TITLE[name]),
        group: t("Dashboard"),
        run: () => setSection(name),
      })),
    ],
  }))

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.background.base}>
      <box width="100%" flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
          {`◆ ${t("Developer Dashboard")}`}
        </text>
        <text fg={theme.text.muted}>{t("← → sections · 1-7 jump · r refresh · t tests · esc back")}</text>
      </box>
      <box width="100%" flexDirection="row" paddingLeft={1} gap={2}>
        <For each={SECTIONS}>
          {(name, index) => (
            <text
              fg={section() === name ? theme.text.action.primary.focused : theme.text.muted}
              attributes={section() === name ? TextAttributes.BOLD : undefined}
            >
              {`${index() + 1} ${t(SECTION_TITLE[name])}`}
            </text>
          )}
        </For>
      </box>
      <box width="100%" flexGrow={1} paddingLeft={1} paddingRight={1}>
        <scrollbox width="100%" height="100%" scrollbarOptions={{ visible: false }}>
          <Switch>
            <Match when={snapshot.error}>
              <text fg={theme.text.feedback.error.base}>{t("Could not read the repository. Press r to retry.")}</text>
            </Match>
            <Match when={!snapshot()}>
              <text fg={theme.text.muted}>{t("Reading repository…")}</text>
            </Match>
            <Match when={snapshot()}>
              <box width={width()} flexDirection="column" gap={1}>
                <Switch>
                  <Match when={section() === "git"}>
                    <GitSection data={snapshot()!} />
                  </Match>
                  <Match when={section() === "ai"}>
                    <AiSection data={snapshot()!} />
                  </Match>
                  <Match when={section() === "live"}>
                    <LiveSection data={snapshot()!} />
                  </Match>
                  <Match when={section() === "code"}>
                    <CodeSection data={snapshot()!} />
                  </Match>
                  <Match when={section() === "shaders"}>
                    <ShaderSection data={snapshot()!} />
                  </Match>
                  <Match when={section() === "progress"}>
                    <ProgressSection data={snapshot()!} />
                  </Match>
                  <Match when={section() === "status"}>
                    <StatusSection data={snapshot()!} tests={tests()} />
                  </Match>
                </Switch>
              </box>
            </Match>
          </Switch>
        </scrollbox>
      </box>
      <box width="100%" flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1}>
        <text fg={theme.text.muted}>{`⎇ ${directory()}`}</text>
        <text fg={theme.text.muted}>{`${SECTIONS.indexOf(section()) + 1}/${SECTIONS.length}`}</text>
      </box>
    </box>
  )
}

export default Plugin.define({
  id: "uf0rs.dashboard",
  setup(context) {
    const [previous, setPrevious] = createSignal({ ...context.ui.router.current() })
    context.ui.router.register({
      name: "dashboard",
      render: () => <DashboardPage context={context} onClose={() => context.ui.router.navigate(previous())} />,
    })
    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "dashboard.open",
              title: t("Developer Dashboard"),
              group: "System",
              slash: { name: "dashboard", aliases: ["dash"] },
              palette: true,
              run() {
                const current = context.ui.router.current()
                if (current.type === "plugin" && current.name === "dashboard") return
                // The router exposes a mutable store; retain the route before navigating.
                setPrevious({ ...current })
                context.ui.dialog.clear()
                context.ui.router.navigate({ type: "plugin", name: "dashboard" })
              },
            },
          ],
        }))
        return null
      },
    })
  },
})
