import { Plugin } from "@uf0rs/plugin/tui"
import { TextAttributes } from "@opentui/core"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Spinner } from "../../component/spinner"
import { usePromptRef } from "../../context/prompt"
import { useTheme } from "../../context/theme"
import { t } from "../../i18n"
import { DialogSelect, type DialogSelectOption, type DialogSelectRef } from "../../ui/dialog-select"
import {
  commonSpeechLanguages,
  isVoiceSupported,
  probeAudioDevices,
  setAudioDevice,
  type AudioDevice,
  type EngineEvent,
} from "../../voice/engine"
import {
  armVoiceTest,
  applyVoiceDevice,
  applyVoiceLang,
  applyVoiceModel,
  bindVoicePersistence,
  clearVoiceSink,
  initVoiceState,
  setVoiceSink,
  stopVoice,
  toggleVoiceRecording,
  voiceDevicePref,
  voiceError,
  voiceLangPref,
  voiceLanguage,
  voiceLastPhrase,
  voiceModelPref,
  voicePhase,
  voiceStatus,
  type VoicePersisted,
} from "../../voice/state"

const LANGUAGE_LABELS: Record<string, string> = {
  "ru-RU": "Русский",
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  "fr-FR": "Français",
  "de-DE": "Deutsch",
  "es-ES": "Español",
  "it-IT": "Italiano",
  "pt-BR": "Português (BR)",
  "zh-CN": "中文",
  "ja-JP": "日本語",
  "uk-UA": "Українська",
  "kk-KZ": "Қазақша",
}

function languageLabel(code: string): string {
  if (!code) return ""
  return LANGUAGE_LABELS[code] ?? code
}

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

function VoiceMenu(props: { context: Plugin.Context }) {
  const theme = useTheme().surface("dialog")
  const toast = props.context.ui.toast
  let select: DialogSelectRef<string> | undefined

  const status = createMemo(() => {
    const phase = voicePhase()
    if (phase === "error") {
      const error = voiceError()
      return `${t("Error")}: ${error === "unsupported" ? t("Voice input works on Windows only") : error}`
    }
    if (phase === "starting") {
      const progress = voiceStatus()
      if (progress?.code === "download") {
        return `${t("Downloading voice model…")}${progress.percent === undefined ? "" : ` ${progress.percent}%`}`
      }
      if (progress?.code === "loading") return t("Loading voice model…")
      if (progress?.code === "microphone") return t("Opening the microphone…")
      return t("Starting the microphone…")
    }
    if (phase === "listening") {
      const language = voiceLanguage()
      const phrase = voiceLastPhrase()
      return [
        t("Recording — speak your task, press again to finish"),
        language ? `(${language})` : "",
        phrase ? `${t("last phrase")}: «${phrase}»` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    }
    return t("Press the microphone button to record")
  })

  const options = createMemo((): DialogSelectOption<string>[] => {
    const lang = voiceLangPref() || voiceLanguage()
    const mic = voiceDevicePref()
    return [
      {
        title: t("Recognition language"),
        value: "lang",
        description: languageLabel(lang) || t("automatic"),
        footer: lang || "",
        footerColor: theme.text.muted,
      },
      {
        title: t("Microphone"),
        value: "mic",
        description: mic ? t("Selected microphone") : t("Windows default microphone"),
        footer: mic ? "✓" : "",
        footerColor: theme.text.feedback.success.base,
      },
      {
        title: t("Recognition quality"),
        value: "quality",
        description: voiceModelPref() === "medium" ? t("Accurate (medium)") : t("Fast (small)"),
        footer: voiceModelPref() === "medium" ? t("Accurate") : t("Fast"),
        footerColor: theme.text.feedback.info.base,
      },
      {
        title: t("Microphone test"),
        value: "test",
        description: t("Speak one phrase — it will show up as a toast"),
      },
      {
        title: t("Stop voice input"),
        value: "stop",
        description: t("Stop the engine and free memory"),
      },
    ]
  })

  const openLanguageMenu = () => {
    // Every language ships with the Whisper model, so nothing needs to be installed.
    const current = voiceLangPref() || "auto"
    const options: DialogSelectOption<string>[] = [
      {
        title: t("Auto detection"),
        value: "auto",
        description: t("Whisper detects the language of each phrase"),
        footer: current === "auto" ? t("active") : "",
        footerColor: theme.text.feedback.success.base,
      },
      ...commonSpeechLanguages.map((code): DialogSelectOption<string> => ({
        title: languageLabel(code),
        value: code,
        description: code,
        footer: current === code ? t("active") : "✓",
        footerColor: theme.text.feedback.success.base,
      })),
    ]
    props.context.ui.dialog.show(() => (
      <DialogSelect
        title={t("Choose the recognition language")}
        renderFilter={false}
        current={current}
        options={options}
        onSelect={(option) => {
          applyVoiceLang(option.value === "auto" ? "" : option.value)
          props.context.ui.dialog.clear()
          toast.show({
            variant: "success",
            message: `${t("Recognition language: ")}${option.value === "auto" ? t("Auto detection") : languageLabel(option.value)}`,
            duration: 4000,
          })
        }}
      />
    ))
  }

  const openMicrophoneMenu = async () => {
    toast.show({ variant: "info", message: t("Loading…"), duration: 2000 })
    let devices: readonly AudioDevice[]
    try {
      devices = await probeAudioDevices()
    } catch (cause) {
      toast.show({ variant: "error", message: cause instanceof Error ? cause.message : String(cause) })
      return
    }
    if (devices.length === 0) {
      toast.show({ variant: "warning", message: t("No microphones found") })
      return
    }
    const current = voiceDevicePref() || devices.find((device) => device.default)?.id
    props.context.ui.dialog.show(() => (
      <DialogSelect
        title={t("Choose the microphone")}
        renderFilter={false}
        current={current || undefined}
        options={devices.map(
          (device): DialogSelectOption<string> => ({
            title: device.name || device.id,
            value: device.id,
            footer: device.default ? t("Default") : "",
            footerColor: device.default ? theme.text.feedback.success.base : theme.text.muted,
          }),
        )}
        onSelect={(option) => {
          void (async () => {
            try {
              await setAudioDevice(option.value)
              applyVoiceDevice(option.value)
              props.context.ui.dialog.clear()
              const name = devices.find((device) => device.id === option.value)?.name ?? option.value
              toast.show({ variant: "success", message: `${t("Microphone: ")}${name}`, duration: 4000 })
            } catch (cause) {
              toast.show({ variant: "error", message: cause instanceof Error ? cause.message : String(cause) })
            }
          })()
        }}
      />
    ))
  }

  const openQualityMenu = () => {
    const current = voiceModelPref() === "medium" ? "medium" : "small"
    const options: DialogSelectOption<string>[] = [
      {
        title: t("Fast (small)"),
        value: "small",
        description: t("Reacts in about a second, good for commands"),
        footer: current === "small" ? t("active") : "",
        footerColor: theme.text.feedback.success.base,
      },
      {
        title: t("Accurate (medium)"),
        value: "medium",
        description: t("Noticeably better on accents and mixed speech, slower"),
        footer: current === "medium" ? t("active") : "",
        footerColor: theme.text.feedback.success.base,
      },
    ]
    props.context.ui.dialog.show(() => (
      <DialogSelect
        title={t("Recognition quality")}
        renderFilter={false}
        current={current}
        options={options}
        onSelect={(option) => {
          applyVoiceModel(option.value === "small" ? "" : option.value)
          props.context.ui.dialog.clear()
          toast.show({
            variant: "success",
            message: `${t("Recognition quality")}: ${option.value === "small" ? t("Fast (small)") : t("Accurate (medium)")}`,
            duration: 4000,
          })
        }}
      />
    ))
  }

  const activate = (value: string) => {
    if (value === "lang") {
      openLanguageMenu()
      return
    }
    if (value === "mic") {
      void openMicrophoneMenu()
      return
    }
    if (value === "quality") {
      openQualityMenu()
      return
    }
    if (value === "test") {
      toast.show({ variant: "info", message: t("Listening — say a phrase"), duration: 3000 })
      void armVoiceTest().then((phrase) => {
        if (phrase) toast.show({ variant: "success", message: `🎤 ${phrase}`, duration: 5000 })
        else toast.show({ variant: "warning", message: t("Did not catch that — try again"), duration: 5000 })
      })
      return
    }
    if (value === "stop") {
      stopVoice()
      toast.show({ variant: "info", message: t("Voice input is off"), duration: 3000 })
    }
  }

  const statusColor = () => (voicePhase() === "error" ? theme.text.feedback.error.base : theme.text.muted)

  return (
    <DialogSelect
      title="/voice"
      options={options()}
      preserveSelection
      renderFilter={false}
      ref={(ref) => (select = ref)}
      footerHints={[{ title: t("toggle"), label: "space" }]}
      bindings={[
        {
          bind: "space",
          title: t("toggle"),
          group: "Voice",
          run: () => {
            const value = select?.selected?.value
            if (value) activate(value)
          },
        },
      ]}
      onSelect={(option) => activate(option.value)}
      footer={
        <text fg={statusColor()} wrapMode="word">
          {status()}
        </text>
      }
    />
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
        id: "voice.menu",
        title: t("Voice input"),
        description: t("Push-to-talk dictation: press the microphone button, speak, press again"),
        group: t("System"),
        palette: true,
        slash: { name: "voice" },
        run: () => {
          if (!isVoiceSupported()) {
            toast.show({ variant: "warning", message: t("Voice input works on Windows only") })
            return
          }
          props.context.ui.dialog.show(() => <VoiceMenu context={props.context} />)
        },
      },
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
    const [persisted, save] = context.storage.store<VoicePersisted>("voice", {
      initial: { lang: "", device: "", model: "" },
    })
    bindVoicePersistence((prefs) => {
      void save((draft) => {
        draft.lang = prefs.lang
        draft.device = prefs.device
        draft.model = prefs.model
      }).catch(() => undefined)
    })
    // Loads persisted preferences without touching the microphone; the engine starts on the
    // first record press and nothing listens before that.
    initVoiceState({
      lang: persisted.lang,
      device: persisted.device,
      model: persisted.model ?? "",
    })
    context.ui.slot({ append: "prompt.footer.status", render: () => <VoiceStatus /> })
    context.ui.slot({ append: "app", render: () => <VoiceRuntime context={context} /> })
  },
})
