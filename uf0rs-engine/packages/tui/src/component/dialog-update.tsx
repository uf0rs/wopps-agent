import { createEffect, createMemo, createResource, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { t } from "../i18n"
import { Keymap } from "../context/keymap"
import { useNewDesigns } from "../config"
import { useTheme } from "../context/theme"
import type { UpdateState } from "../context/update-notification"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { errorMessage } from "../util/error"
import { Spinner } from "./spinner"

/**
 * Release notes as plain text, short enough for the update dialog: markdown is stripped
 * and only the first lines are kept, so a glance answers "what changed?".
 */
export function summarizeReleaseNotes(body: string | undefined): string | undefined {
  if (!body?.trim()) return undefined
  const lines = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>]/g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s*/, "").trim())
    .filter(Boolean)
  if (lines.length === 0) return undefined
  const head = lines.slice(0, 10)
  return lines.length > head.length ? `${head.join("\n")}…` : head.join("\n")
}

export function DialogUpdate(props: {
  check?: (signal: AbortSignal) => Promise<string | undefined>
  state: () => UpdateState | undefined
  skip: () => void
  install: () => Promise<void>
  restart: () => void
}) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const newDesigns = useNewDesigns()
  const [error, setError] = createSignal<string>()
  const [active, setActive] = createSignal(0)
  const controller = new AbortController()
  onCleanup(() => controller.abort())

  dialog.setCentered(true)

  const [check] = createResource(
    () => props.check,
    (check) =>
      check(controller.signal).catch((error) => {
        if (!controller.signal.aborted) setError(errorMessage(error))
        return undefined
      }),
  )
  const state = createMemo(() => {
    const message = error()
    if (message) return { type: "check-failed" as const, message }
    const current = props.state()
    if (current?.type === "installing") return current
    if (check.loading) return { type: "checking" as const }
    const unavailable = check()
    if (unavailable) return { type: "unavailable" as const, message: unavailable }
    return current ?? { type: "current" as const }
  })
  const availableVersion = createMemo(() => {
    const current = props.state()
    return current?.type === "available" ? current.version : undefined
  })
  // "What changed?" straight from the release the update would install. Offline or
  // rate-limited: the dialog still works, just without the changelog.
  const [notes] = createResource(availableVersion, async (version: string) => {
    try {
      const response = await fetch(`https://api.github.com/repos/uf0rs/wopps-agent/releases/tags/v${version}`, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "WOPPS-AGENT" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      })
      if (!response.ok) return undefined
      const data: { body?: string } = await response.json()
      return summarizeReleaseNotes(data.body)
    } catch {
      return undefined
    }
  })
  const buttons = createMemo(() => {
    const type = state().type
    if (type === "installing") return []
    const confirm =
      type === "available"
        ? { label: t("Update"), run: props.install }
        : type === "installed"
          ? { label: t("Restart"), run: props.restart }
          : undefined
    return [
      {
        label: t("Skip"),
        run: () => {
          props.skip()
          dialog.clear()
        },
      },
      ...(confirm ? [confirm] : []),
    ]
  })

  createEffect(() => setActive(Math.max(0, buttons().length - 1)))

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "return",
        title: t("Confirm update action"),
        group: "Dialog",
        run: () => void buttons()[newDesigns() ? buttons().length - 1 : active()]?.run(),
      },
      ...(newDesigns() ? [] : ["left", "right", "tab", "shift+tab"]).map((bind) => ({
        bind,
        title:
          bind === "left" || bind === "shift+tab" ? t("Previous update action") : t("Next update action"),
        group: "Dialog",
        run: () => {
          const count = buttons().length
          if (count) setActive((value) => (value + 1) % count)
        },
      })),
    ],
  }))

  return (
    <DialogLayout
      header={
        <DialogHeader
          title={
            state().type === "installing"
              ? t("Updating WOPPS")
              : state().type === "available" || state().type === "failed"
                ? t("Update available")
                : t("Update")
          }
        />
      }
      footer={{
        actions: {
          primary: buttons().map((button, index) => ({
            title: button.label.toLowerCase(),
            key: index === buttons().length - 1 ? "enter" : undefined,
            onTrigger: () => void button.run(),
          })),
        },
      }}
      legacyFooter={
        <Show when={buttons().length > 0}>
          <box flexDirection="row" justifyContent="flex-end">
            <For each={buttons()}>
              {(button, index) => (
                <box
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={active() === index() ? theme.background.action.primary.focused : undefined}
                  onMouseUp={() => void button.run()}
                >
                  <text fg={active() === index() ? theme.text.action.primary.focused : theme.text.muted}>
                    {button.label}
                  </text>
                </box>
              )}
            </For>
          </box>
        </Show>
      }
    >
      <Show when={state()} keyed>
        {(current) => (
          <Switch>
            <Match when={current.type === "checking"}>
              <Spinner shimmer={theme.text.base}>{t("Checking for updates…")}</Spinner>
            </Match>
            <Match when={current.type === "available"}>
              <box flexDirection="column" gap={1}>
                <text fg={theme.text.action.primary.selected}>
                  {availableVersion() ? `v${availableVersion()}` : ""}
                </text>
                <text fg={theme.text.muted} wrapMode="word">
                  {t("An update is available. After installing, you'll be prompted to restart WOPPS.")}
                </text>
                <Show when={notes()}>
                  <text fg={theme.text.muted} wrapMode="word">
                    {notes()}
                  </text>
                </Show>
              </box>
            </Match>
            <Match when={current.type === "installing"}>
              <Spinner shimmer={theme.text.base}>
                {current.type === "installing" ? `${t("Installing WOPPS")} ${current.version}…` : ""}
              </Spinner>
            </Match>
            <Match when={current.type === "installed"}>
              <text fg={theme.text.muted} wrapMode="word">
                {t("Update successful! Restart closes WOPPS, then run uf0rs to use the new version.")}
              </text>
            </Match>
            <Match when={current.type === "current"}>
              <text fg={theme.text.muted}>{t("WOPPS is already up to date.")}</text>
            </Match>
            <Match when={current.type === "unavailable"}>
              <text fg={theme.text.muted} wrapMode="word">
                {current.type === "unavailable" ? current.message : ""}
              </text>
            </Match>
            <Match when={current.type === "failed" || current.type === "check-failed"}>
              <text fg={theme.text.feedback.error.base}>
                {current.type === "failed" || current.type === "check-failed" ? current.message : ""}
              </text>
            </Match>
          </Switch>
        )}
      </Show>
    </DialogLayout>
  )
}
