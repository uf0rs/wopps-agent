import { Plugin } from "@uf0rs/plugin/tui"
import { Show, createEffect, createMemo, onCleanup, onMount } from "solid-js"
import { Spinner } from "../../component/spinner"
import { usePromptRef } from "../../context/prompt"
import { useTheme } from "../../context/theme"
import { t } from "../../i18n"
import { useDialog } from "../../ui/dialog"
import { DialogSelect, type DialogSelectOption, type DialogSelectRef } from "../../ui/dialog-select"
import {
  commonSpeechLanguages,
  isVoiceSupported,
  probeAudioDevices,
  setAudioDevice,
  type AudioDevice,
  type EngineEvent,
} from "../../voice/engine"
import { routeTranscript } from "../../voice/routing"
import {
  armVoiceTest,
  applyVoiceDevice,
  applyVoiceLang,
  applyVoiceModel,
  applyVoiceModes,
  bindVoicePersistence,
  clearVoiceSink,
  initVoiceState,
  setVoiceSink,
  setVoiceMode,
  startVoice,
  stopVoice,
  toggleVoicePtt,
  voiceDevicePref,
  voiceError,
  voiceLangPref,
  voiceLanguage,
  voiceLastPhrase,
  voiceModelPref,
  voiceModes,
  voicePhase,
  voicePtt,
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

function VoiceStatus() {
  const theme = useTheme()
  const phase = voicePhase
  const ptt = voicePtt
  const label = t("voice")
  const badge = createMemo(() => {
    const modes = voiceModes()
    if (modes.text && modes.commands) return "tc"
    if (modes.text) return "t"
    if (modes.commands) return "c"
    return ""
  })
  const idle = () => {
    if (phase() === "starting") return <Spinner color={theme.hue.interactive[200]}>{label}</Spinner>
    if (phase() === "error") return <text fg={theme.text.feedback.error.base}>{`${label}!`}</text>
    if (phase() === "off") return <text fg={theme.text.muted}>{label}</text>
    return <text fg={theme.text.feedback.success.base}>{`${label}${badge() ? `·${badge()}` : ""}`}</text>
  }
  // The footer chip doubles as the push-to-talk button: click to record a task by voice,
  // click again to cut the phrase and recognize it exactly as spoken.
  return (
    <box flexShrink={0} onMouseUp={() => toggleVoicePtt()}>
      <Show when={ptt() !== "off"} fallback={idle()}>
        <text fg={ptt() === "finalizing" ? theme.text.feedback.info.base : theme.text.feedback.error.base}>
          {ptt() === "finalizing" ? `${label}…` : `● ${t("recording")}`}
        </text>
      </Show>
    </box>
  )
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
      return [t("Listening"), language ? `(${language})` : "", phrase ? `${t("last phrase")}: «${phrase}»` : ""]
        .filter(Boolean)
        .join(" · ")
    }
    return t("Voice input is off")
  })

  const options = createMemo((): DialogSelectOption<string>[] => {
    const modes = voiceModes()
    const state = (value: boolean) => (value ? t("on") : t("off"))
    const color = (value: boolean) => (value ? theme.text.feedback.success.base : theme.text.muted)
    const lang = voiceLangPref() || voiceLanguage()
    const mic = voiceDevicePref()
    return [
      {
        title: t("Voice text input"),
        value: "text",
        description: t("Recognized speech is typed into the prompt"),
        footer: state(modes.text),
        footerColor: color(modes.text),
      },
      {
        title: t("Voice commands"),
        value: "commands",
        description: t("Phrases are sent immediately; exact command names run as commands"),
        footer: state(modes.commands),
        footerColor: color(modes.commands),
      },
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
        description: t("Turn off both modes and stop the microphone"),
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
    if (value === "text" || value === "commands") {
      setVoiceMode(value, !voiceModes()[value])
      return
    }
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
        if (!voiceModes().text && !voiceModes().commands) stopVoice()
      })
      return
    }
    if (value === "stop") applyVoiceModes({ text: false, commands: false })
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

function VoiceCommands(props: { context: Plugin.Context }) {
  const promptRef = usePromptRef()
  const dialogs = useDialog()
  const toast = props.context.ui.toast

  // Silence after dictation that equals this sends the message, like dictating + Enter.
  const AUTO_SEND_DELAY = 3000
  let pendingSend: { text: string; timer: ReturnType<typeof setTimeout> } | undefined

  const commandNames = () => {
    const names = new Set<string>()
    for (const command of props.context.keymap.commands()) {
      if (!command.slash) continue
      names.add(command.slash.name.toLowerCase())
      for (const alias of command.slash.aliases ?? []) names.add(alias.toLowerCase())
    }
    return names
  }

  // Arms the send-after-silence timer for the exact text dictation left in the prompt.
  const scheduleAutoSend = (text: string) => {
    if (pendingSend) clearTimeout(pendingSend.timer)
    pendingSend = {
      text,
      timer: setTimeout(() => {
        const armed = pendingSend
        pendingSend = undefined
        if (!armed) return
        const ref = promptRef.current
        // Only fire when the prompt still holds exactly what dictation left: a manual edit
        // or an open dialog means the user wants to stay in control.
        if (!ref || ref.current.text !== armed.text) return
        if (dialogs.stack.length > 0) return
        ref.submit()
        toast.show({ variant: "info", title: "🎤", message: armed.text, duration: 4000 })
      }, AUTO_SEND_DELAY),
    }
  }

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
    scheduleAutoSend(next)
  }

  // Sends the phrase the way Enter would, extending whatever is already typed.
  const send = (text: string) => {
    const ref = promptRef.current
    if (!ref) {
      toast.show({ variant: "warning", message: t("Open a session first") })
      return
    }
    const current = ref.current
    ref.set({ ...current, text: current.text ? `${current.text} ${text}` : text })
    ref.submit()
    toast.show({ variant: "info", title: "🎤", message: text, duration: 4000 })
  }

  // Shows the spoken command in the prompt for a moment so every phrase is visible in the
  // chat, then clears it — but never clobbers text the user already typed.
  const echoLabel = (label: string) => {
    const ref = promptRef.current
    if (!ref || ref.current.text) return
    ref.set({ ...ref.current, text: label })
    setTimeout(() => {
      const live = promptRef.current
      if (live && live.current.text === label) live.set({ ...live.current, text: "" })
    }, 400)
  }

  const runCommand = (name: string, input: string) => {
    const label = `/${name}${input ? ` ${input}` : ""}`
    const command = props.context.keymap.commands().find((candidate) => {
      const slash = candidate.slash
      if (!slash) return false
      return slash.name === name || slash.aliases?.includes(name) === true
    })
    if (command?.id) {
      echoLabel(label)
      props.context.keymap.dispatch(command.id, input || undefined)
      toast.show({ variant: "info", title: "🎤", message: label, duration: 4000 })
      return
    }
    // Location-defined commands live outside the keymap: send them through the prompt like typed input.
    const ref = promptRef.current
    if (!ref) {
      toast.show({ variant: "warning", message: t("Open a session first") })
      return
    }
    ref.set({ ...ref.current, text: label })
    ref.submit()
    toast.show({ variant: "info", title: "🎤", message: label, duration: 4000 })
  }

  const sink = (event: EngineEvent) => {
    if (event.type !== "result") return
    const action = routeTranscript(event.text, voiceModes(), commandNames())
    if (action.type === "insert") insert(action.text)
    else if (action.type === "send") send(action.text)
    else if (action.type === "command") runCommand(action.name, action.input)
    // Push-to-talk dictation works even with both modes off: the task still lands in the prompt.
    else if (voicePtt() !== "off") insert(event.text)
  }
  setVoiceSink(sink)
  onCleanup(() => {
    clearVoiceSink(sink)
    if (pendingSend) clearTimeout(pendingSend.timer)
  })

  props.context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "voice.menu",
        title: t("Voice input"),
        description: t("Dictate text and run commands with your voice"),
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
          toggleVoicePtt()
          toast.show({
            variant: "info",
            duration: 6000,
            message:
              voicePtt() === "recording"
                ? t("Recording — speak your task, press again to finish")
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

  // A mismatch between interface and recognition language is a deliberate choice now that the
  // model covers every language in the menu, so no warning is needed.

  onMount(() => {
    const modes = voiceModes()
    if (modes.text || modes.commands) startVoice()
  })

  return null
}

export default Plugin.define({
  id: "uf0rs.voice",
  setup(context) {
    const [persisted, save] = context.storage.store<VoicePersisted>("voice", {
      initial: { text: false, commands: false, lang: "", device: "", model: "" },
    })
    bindVoicePersistence((prefs) => {
      void save((draft) => {
        draft.text = prefs.text
        draft.commands = prefs.commands
        draft.lang = prefs.lang
        draft.device = prefs.device
        draft.model = prefs.model
      }).catch(() => undefined)
    })
    // Loads persisted preferences without touching the microphone; VoiceCommands starts it on mount.
    initVoiceState({
      text: persisted.text,
      commands: persisted.commands,
      lang: persisted.lang,
      device: persisted.device,
      model: persisted.model ?? "",
    })
    context.ui.slot({ append: "prompt.footer.status", render: () => <VoiceStatus /> })
    context.ui.slot({ append: "app", render: () => <VoiceCommands context={context} /> })
  },
})
