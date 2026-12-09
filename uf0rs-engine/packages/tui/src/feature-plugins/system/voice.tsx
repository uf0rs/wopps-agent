import { Plugin } from "@uf0rs/plugin/tui"
import { Show, createEffect, createMemo, onCleanup, onMount } from "solid-js"
import { Spinner } from "../../component/spinner"
import { usePromptRef } from "../../context/prompt"
import { useTheme } from "../../context/theme"
import { t, useInterfaceLanguage } from "../../i18n"
import { DialogSelect, type DialogSelectOption, type DialogSelectRef } from "../../ui/dialog-select"
import {
  installSpeechLanguage,
  isVoiceSupported,
  languageMenuItems,
  openWindowsLanguageSettings,
  probeAudioDevices,
  probeRecognizers,
  setAudioDevice,
  type AudioDevice,
  type EngineEvent,
  type Recognizer,
} from "../../voice/engine"
import { routeTranscript } from "../../voice/routing"
import {
  armVoiceTest,
  applyVoiceDevice,
  applyVoiceLang,
  applyVoiceModes,
  bindVoicePersistence,
  clearVoiceSink,
  initVoiceState,
  setVoiceSink,
  setVoiceMode,
  startVoice,
  stopVoice,
  voiceDevicePref,
  voiceError,
  voiceLangPref,
  voiceLanguage,
  voiceLastPhrase,
  voiceModes,
  voicePhase,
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
  const label = t("voice")
  const badge = createMemo(() => {
    const modes = voiceModes()
    if (modes.text && modes.commands) return "tc"
    if (modes.text) return "t"
    if (modes.commands) return "c"
    return ""
  })
  return (
    <Show when={phase() !== "off"}>
      <box flexShrink={0}>
        <Show
          when={phase() === "starting"}
          fallback={
            <text fg={phase() === "error" ? theme.text.feedback.error.base : theme.text.feedback.success.base}>
              {phase() === "error" ? `${label}!` : `${label}${badge() ? `·${badge()}` : ""}`}
            </text>
          }
        >
          <Spinner color={theme.hue.interactive[200]}>{label}</Spinner>
        </Show>
      </box>
    </Show>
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
    if (phase === "starting") return t("Starting the microphone…")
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

  const openLanguageMenu = async () => {
    toast.show({ variant: "info", message: t("Loading…"), duration: 2000 })
    let installed: readonly Recognizer[]
    try {
      installed = await probeRecognizers()
    } catch (cause) {
      toast.show({ variant: "error", message: cause instanceof Error ? cause.message : String(cause) })
      return
    }
    const items = languageMenuItems(installed)
    const current = voiceLangPref() || voiceLanguage()
    props.context.ui.dialog.show(() => (
      <DialogSelect
        title={t("Choose the recognition language")}
        renderFilter={false}
        current={current || undefined}
        options={[
          ...items.map((item): DialogSelectOption<string> => ({
            title: languageLabel(item.language),
            value: item.language,
            description: item.installed ? item.language : `${item.language} — ${t("not installed")}`,
            footer: item.installed ? (item.language === voiceLanguage() ? t("active") : "✓") : t("install"),
            footerColor: item.installed ? theme.text.feedback.success.base : theme.text.feedback.info.base,
          })),
          {
            title: t("Windows language settings"),
            value: "__settings__",
            description: "ms-settings:regionlanguage",
            footer: "↵",
            footerColor: theme.text.muted,
          },
        ]}
        onSelect={(option) => {
          if (option.value === "__settings__") {
            openWindowsLanguageSettings()
            props.context.ui.dialog.clear()
            return
          }
          const item = items.find((entry) => entry.language === option.value)
          if (!item) return
          if (item.installed) {
            applyVoiceLang(option.value)
            props.context.ui.dialog.clear()
            toast.show({
              variant: "success",
              message: `${t("Recognition language: ")}${languageLabel(option.value)}`,
              duration: 4000,
            })
            return
          }
          void installLanguage(option.value)
        }}
      />
    ))
  }

  const installLanguage = async (lang: string) => {
    const label = languageLabel(lang)
    toast.show({
      variant: "info",
      message: `${t("Installing language: ")}${label}. ${t("Confirm the Windows prompt to continue")}`,
      duration: 15_000,
    })
    let failure: unknown
    try {
      await installSpeechLanguage(lang)
    } catch (cause) {
      failure = cause
    }
    // The installer can die with its console while Windows finishes in the background, so the
    // recognizer list is the source of truth for success.
    let installed: readonly Recognizer[] = []
    try {
      installed = await probeRecognizers()
    } catch {
      // The next engine start probes again anyway.
    }
    if (installed.some((entry) => entry.language === lang)) {
      applyVoiceLang(lang)
      props.context.ui.dialog.clear()
      toast.show({ variant: "success", message: `${t("Language installed: ")}${label}`, duration: 5000 })
      return
    }
    toast.show({
      variant: "error",
      message: `${t("Language installation failed")}: ${failure instanceof Error ? failure.message : String(failure)}`,
      duration: 10_000,
    })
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

  const activate = (value: string) => {
    if (value === "text" || value === "commands") {
      setVoiceMode(value, !voiceModes()[value])
      return
    }
    if (value === "lang") {
      void openLanguageMenu()
      return
    }
    if (value === "mic") {
      void openMicrophoneMenu()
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
  const toast = props.context.ui.toast

  const commandNames = () => {
    const names = new Set<string>()
    for (const command of props.context.keymap.commands()) {
      if (!command.slash) continue
      names.add(command.slash.name.toLowerCase())
      for (const alias of command.slash.aliases ?? []) names.add(alias.toLowerCase())
    }
    return names
  }

  const insert = (text: string) => {
    const ref = promptRef.current
    if (!ref) {
      toast.show({ variant: "warning", message: t("Open a session first") })
      return
    }
    const current = ref.current
    const base = current.text
    ref.set({ ...current, text: base ? (/\s$/.test(base) ? base + text : `${base} ${text}`) : text })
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
  }
  setVoiceSink(sink)
  onCleanup(() => clearVoiceSink(sink))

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
      duration: 10_000,
    })
  })

  // A recognizer for another language hears gibberish, so say once which pack is missing.
  let warnedLanguage = false
  createEffect(() => {
    if (warnedLanguage || voicePhase() !== "listening") return
    const recognizer = voiceLanguage()
    if (!recognizer || recognizer.startsWith(useInterfaceLanguage()())) return
    warnedLanguage = true
    toast.show({
      variant: "warning",
      message: `${t("Recognition language: ")}${recognizer}${t(
        " — install the matching Windows speech pack to understand this language.",
      )}`,
      duration: 15_000,
    })
  })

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
      initial: { text: false, commands: false, lang: "", device: "" },
    })
    bindVoicePersistence((prefs) => {
      void save((draft) => {
        draft.text = prefs.text
        draft.commands = prefs.commands
        draft.lang = prefs.lang
        draft.device = prefs.device
      }).catch(() => undefined)
    })
    // Loads persisted preferences without touching the microphone; VoiceCommands starts it on mount.
    initVoiceState({
      text: persisted.text,
      commands: persisted.commands,
      lang: persisted.lang,
      device: persisted.device,
    })
    context.ui.slot({ append: "prompt.footer.status", render: () => <VoiceStatus /> })
    context.ui.slot({ append: "app", render: () => <VoiceCommands context={context} /> })
  },
})
