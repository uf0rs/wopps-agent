import { Plugin } from "@uf0rs/plugin/tui"
import { TextAttributes } from "@opentui/core"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { Spinner } from "../../component/spinner"
import { usePromptRef } from "../../context/prompt"
import { useTheme } from "../../context/theme"
import { t } from "../../i18n"
import { isVoiceSupported, type EngineEvent } from "../../voice/engine"
import { clearVoiceSink, setVoiceSink, toggleVoiceRecording, voiceError, voicePhase } from "../../voice/state"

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

  let toastedError = ""
  createEffect(() => {
    const value = voicePhase() === "error" ? voiceError() : ""
    if (!value || value === toastedError) return
    toastedError = value
    toast.show({
      variant: "error",
      message: value === "unsupported" ? t("Voice input works on Windows only") : value,
      duration: 30_000,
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
