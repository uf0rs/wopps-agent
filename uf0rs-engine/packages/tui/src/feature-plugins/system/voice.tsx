import { Plugin } from "@uf0rs/plugin/tui"
import { TextAttributes } from "@opentui/core"
import { openUrl } from "@uf0rs/util/open"
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Switch } from "solid-js"
import { Spinner } from "../../component/spinner"
import { Keymap } from "../../context/keymap"
import { usePromptRef } from "../../context/prompt"
import { useTheme } from "../../context/theme"
import { t } from "../../i18n"
import { DialogHeader, DialogLayout, useDialog } from "../../ui/dialog"
import { diagnoseVoiceSetup, installVoiceLibs, isVoiceSupported, type EngineEvent } from "../../voice/engine"
import {
  clearVoiceSink,
  setVoiceSink,
  toggleVoiceRecording,
  voiceError,
  voicePhase,
  voiceStatus,
} from "../../voice/state"

/**
 * The record button in the prompt footer. It looks and behaves like a physical button:
 * raised at rest, brighter on hover, sunken while pressed, and red with a bold dot while
 * the microphone is open. Press once to record, press again to insert the phrase.
 */
function VoiceStatus() {
  const theme = useTheme()
  const [hovered, setHovered] = createSignal(false)
  const [pressed, setPressed] = createSignal(false)
  const phase = voicePhase
  const label = t("voice")

  const recording = () => phase() === "listening"
  const loading = () => phase() === "starting"
  const failed = () => phase() === "error"

  const borderColor = () => {
    if (recording() || failed()) return theme.text.feedback.error.base
    if (loading()) return theme.hue.interactive[200]
    if (hovered() || pressed()) return theme.hue.accent[200]
    return theme.border.base
  }
  const backgroundColor = () => {
    if (pressed()) return theme.background.action.primary.focused
    if (recording() || hovered()) return theme.background.raised.high
    return theme.background.raised.base
  }
  const textColor = () => {
    if (recording() || failed()) return theme.text.feedback.error.base
    if (hovered() || pressed()) return theme.text.base
    return theme.text.muted
  }
  const content = () => {
    if (loading()) return <Spinner color={theme.hue.interactive[200]}>{label}</Spinner>
    if (recording())
      return (
        <text fg={textColor()} attributes={TextAttributes.BOLD}>
          {`● ${t("recording")}`}
        </text>
      )
    if (failed()) return <text fg={textColor()}>{`${label}!`}</text>
    return <text fg={textColor()}>{label}</text>
  }

  return isVoiceSupported() ? (
    <box
      flexShrink={0}
      border={["left", "right"]}
      borderColor={borderColor()}
      backgroundColor={backgroundColor()}
      paddingLeft={1}
      paddingRight={1}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseDown={() => setPressed(true)}
      onMouseUp={() => {
        setPressed(false)
        toggleVoiceRecording()
      }}
    >
      {content()}
    </box>
  ) : null
}

/**
 * Offered when a recording start fails because the toolchain is incomplete: either Python
 * itself is missing (open the official download page) or the recognition libraries are
 * (install them right here and start recording immediately afterwards).
 */
function VoiceSetupDialog(props: { context: Plugin.Context; kind: "python" | "libs"; missing?: readonly string[] }) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const toast = props.context.ui.toast
  const [phase, setPhase] = createSignal<"ask" | "installing" | "failed">("ask")
  const [failure, setFailure] = createSignal("")

  dialog.setCentered(true)

  const close = () => dialog.clear()

  const download = () => {
    openUrl("https://www.python.org/downloads/").catch(() => undefined)
    toast.show({
      variant: "info",
      message: t("The Python download page has opened — install it, then press the microphone again"),
      duration: 8000,
    })
    close()
  }

  const install = () => {
    setPhase("installing")
    installVoiceLibs().then(
      () => {
        toast.show({ variant: "success", message: t("Libraries installed — turning on the microphone"), duration: 5000 })
        close()
        // The engine failed to start before; the toolchain is complete now, so retry.
        toggleVoiceRecording()
      },
      (error) => {
        setFailure(error instanceof Error ? error.message : String(error))
        setPhase("failed")
      },
    )
  }

  const buttons = createMemo(() => {
    const current = phase()
    if (current === "installing") return []
    if (current === "failed") return [{ label: t("ok"), run: close }]
    if (props.kind === "python")
      return [
        { label: t("cancel"), run: close },
        { label: t("Download Python"), run: download },
      ]
    return [
      { label: t("cancel"), run: close },
      { label: t("Install"), run: install },
    ]
  })

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "return",
        title: t("Confirm"),
        group: "Dialog",
        run: () => void buttons()[buttons().length - 1]?.run(),
      },
    ],
  }))

  return (
    <DialogLayout
      header={
        <DialogHeader
          title={props.kind === "python" ? t("Voice input needs Python") : t("Missing voice libraries")}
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
        <box flexDirection="row" justifyContent="flex-end">
          <For each={buttons()}>
            {(button) => (
              <box paddingLeft={1} paddingRight={1} onMouseUp={() => button.run()}>
                <text fg={theme.text.muted}>{button.label}</text>
              </box>
            )}
          </For>
        </box>
      }
    >
      <Switch>
        <Match when={phase() === "installing"}>
          <Spinner color={theme.hue.interactive[200]}>{t("Installing libraries…")}</Spinner>
        </Match>
        <Match when={phase() === "failed"}>
          <text fg={theme.text.feedback.error.base} wrapMode="word">
            {`${t("Library installation failed")}: ${failure()}`}
          </text>
        </Match>
        <Match when={props.kind === "python"}>
          <text fg={theme.text.muted} wrapMode="word">
            {t(
              "Speech recognition runs offline with Python and a few libraries. Download and install Python 3.10 or newer, then press the microphone again.",
            )}
          </text>
        </Match>
        <Match when={true}>
          <text fg={theme.text.muted} wrapMode="word">
            {`${t("Not installed: ")}${(props.missing ?? []).join(", ")}. ${t("Install now?")}`}
          </text>
        </Match>
      </Switch>
    </DialogLayout>
  )
}

/**
 * Bridges the recognizer into the chat: recognized speech is inserted into the prompt and
 * stays there. Nothing is ever sent automatically — sending is always the user's Enter or
 * send button — and no phrase is routed to commands.
 */
function VoiceRuntime(props: { context: Plugin.Context }) {
  const promptRef = usePromptRef()
  const toast = props.context.ui.toast

  const insert = (text: string) => {
    const ref = promptRef.current
    if (!ref) {
      toast.show({ variant: "warning", message: t("Open a session first") })
      return
    }
    const current = ref.current
    const base = current.text
    const next = base ? (/\s$/.test(base) ? base + text : `${base} ${text}`) : text
    ref.set({ ...current, text: next })
  }

  const sink = (event: EngineEvent) => {
    if (event.type !== "result") return
    insert(event.text)
  }
  setVoiceSink(sink)
  onCleanup(() => clearVoiceSink(sink))

  props.context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "voice.record",
        title: t("Record voice"),
        description: t("Press once to record, again to finish"),
        group: t("System"),
        palette: true,
        slash: { name: "rec" },
        run: () => {
          if (!isVoiceSupported()) {
            toast.show({ variant: "warning", message: t("Voice input works on Windows only") })
            return
          }
          toggleVoiceRecording()
          const phase = voicePhase()
          toast.show({
            variant: "info",
            duration: 6000,
            message:
              phase === "listening"
                ? t("Recording — speak your task, press again to finish")
                : phase === "starting"
                  ? t("Starting the microphone…")
                  : t("Recording finished"),
          })
        },
      },
    ],
  }))

  // A failed recording start is almost always a missing toolchain on a fresh machine:
  // diagnose it and offer the exact fix instead of a raw engine error.
  let wasErrored = false
  createEffect(() => {
    const errored = voicePhase() === "error"
    if (!errored) {
      wasErrored = false
      return
    }
    if (wasErrored) return
    wasErrored = true
    const value = voiceError()
    if (value === "unsupported") {
      toast.show({ variant: "error", message: t("Voice input works on Windows only"), duration: 30_000 })
      return
    }
    void diagnoseVoiceSetup().then((status) => {
      // The user may have pressed again while the probe was running.
      if (voicePhase() !== "error") return
      if (!status.python) {
        props.context.ui.dialog.show(() => <VoiceSetupDialog context={props.context} kind="python" />)
        return
      }
      if (status.missing.length > 0) {
        props.context.ui.dialog.show(() => (
          <VoiceSetupDialog context={props.context} kind="libs" missing={status.missing} />
        ))
        return
      }
      if (value) toast.show({ variant: "error", message: value, duration: 30_000 })
    })
  })

  // The first run downloads the recognition model once; say so instead of spinning in silence.
  let downloadToasted = false
  createEffect(() => {
    if (voicePhase() !== "starting") {
      downloadToasted = false
      return
    }
    const status = voiceStatus()
    if (status?.code !== "download" || downloadToasted) return
    downloadToasted = true
    toast.show({
      variant: "info",
      message: `${t("Downloading the voice model…")}${status.percent === undefined ? "" : ` ${status.percent}%`}`,
      duration: 6000,
    })
  })

  // Nothing starts here: the microphone is off until the record button is pressed.
  return null
}

export default Plugin.define({
  id: "uf0rs.voice",
  setup(context) {
    // No settings dialog and no persisted preferences: automatic language detection, the
    // system default microphone and the fast model are all the voice input needs.
    context.ui.slot({ append: "prompt.footer.status", render: () => <VoiceStatus /> })
    context.ui.slot({ append: "app", render: () => <VoiceRuntime context={context} /> })
  },
})
