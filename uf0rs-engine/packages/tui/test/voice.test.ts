import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import {
  audioDevicesScript,
  commonSpeechLanguages,
  ensureVoiceScript,
  languageMenuItems,
  parseEngineLine,
  powershellScript,
  speechPackScript,
  voiceScriptPath,
} from "../src/voice/engine"
import { routeTranscript } from "../src/voice/routing"

describe("voice engine protocol", () => {
  test("parses every recognizer event", () => {
    expect(parseEngineLine('{"type":"ready","language":"ru-RU","display":"Russian","items":[{"language":"ru-RU","display":"Russian"}]}')).toEqual({
      type: "ready",
      language: "ru-RU",
      display: "Russian",
      available: [{ language: "ru-RU", display: "Russian" }],
    })
    expect(parseEngineLine('{"type":"ready","language":"en-US"}')).toEqual({
      type: "ready",
      language: "en-US",
      display: "en-US",
      available: [],
    })
    expect(parseEngineLine('{"type":"result","text":"привет","confidence":0.87}')).toEqual({
      type: "result",
      text: "привет",
      confidence: 0.87,
    })
    expect(parseEngineLine('{"type":"rejected","text":"шум"}')).toEqual({ type: "rejected", text: "шум" })
    expect(parseEngineLine('{"type":"error","message":"no microphone"}')).toEqual({
      type: "error",
      message: "no microphone",
    })
  })

  test("tolerates noise, BOM and incomplete payloads", () => {
    expect(parseEngineLine("")).toBeUndefined()
    expect(parseEngineLine("Add-Type : garbage")).toBeUndefined()
    expect(parseEngineLine('\uFEFF{"type":"ready","language":"en-US"}')).toEqual({
      type: "ready",
      language: "en-US",
      display: "en-US",
      available: [],
    })
    expect(parseEngineLine('{"type":"result","text":"   "}')).toBeUndefined()
    expect(parseEngineLine('{"type":"result"}')).toBeUndefined()
    expect(parseEngineLine('{"type":"mystery"}')).toBeUndefined()
    expect(parseEngineLine('{"type":"error"}')).toEqual({ type: "error", message: "Speech engine failed" })
  })

  test("ships an ASCII-only PowerShell script with the recognizer wired up", () => {
    expect([...powershellScript].every((character) => character.charCodeAt(0) < 128)).toBe(true)
    expect(powershellScript).toContain("InstalledRecognizers")
    expect(powershellScript).toContain("DictationGrammar")
    expect(powershellScript).toContain("RecognizeAsync")
    expect(powershellScript).toContain("SetInputToDefaultAudioDevice")
    expect(powershellScript).toContain("UF0RS_VOICE_LANG")
    expect(powershellScript).toContain("ListOnly")
    expect(powershellScript).toContain("EndSilenceTimeout")
    expect(powershellScript).toContain("param(")
  })

  test("ships an ASCII-only microphone helper with enumeration and default switching", () => {
    expect([...audioDevicesScript].every((character) => character.charCodeAt(0) < 128)).toBe(true)
    expect(audioDevicesScript).toContain("IMMDeviceEnumerator")
    expect(audioDevicesScript).toContain("EnumAudioEndpoints")
    expect(audioDevicesScript).toContain("SetDefaultEndpoint")
    expect(audioDevicesScript).toContain("PolicyConfigClient")
    expect(audioDevicesScript).toContain("FriendlyNameKey")
  })

  test("ships an ASCII-only speech pack installer that self-elevates", () => {
    expect([...speechPackScript].every((character) => character.charCodeAt(0) < 128)).toBe(true)
    expect(speechPackScript).toContain("Add-WindowsCapability")
    expect(speechPackScript).toContain("RunAs")
    expect(speechPackScript).toContain("Language.Speech")
    expect(speechPackScript).toContain("Language.Basic")
  })

  test("language menu merges common languages with whatever is installed", () => {
    const items = languageMenuItems([
      { language: "fr-FR", display: "fr-FR" },
      { language: "pl-PL", display: "Polish" },
    ])
    const installed = new Map(items.map((item) => [item.language, item.installed]))
    expect(installed.get("ru-RU")).toBe(false)
    expect(installed.get("en-US")).toBe(false)
    expect(installed.get("fr-FR")).toBe(true)
    expect(installed.get("pl-PL")).toBe(true) // installed but outside the common list
    expect(commonSpeechLanguages).toContain("uk-UA")
    expect(items.length).toBe(commonSpeechLanguages.length + 1)
  })

  test("writes the recognizer script to a stable path", () => {
    const file = ensureVoiceScript()
    expect(file).toBe(voiceScriptPath())
    expect(fs.readFileSync(file, "utf8")).toBe(powershellScript)
    expect(ensureVoiceScript()).toBe(file)
  })
})

describe("voice routing", () => {
  const commands = new Set(["models", "reload", "resume"])

  test("ignores empty phrases and disabled modes", () => {
    expect(routeTranscript("   ", { text: true, commands: true }, commands)).toEqual({ type: "ignore" })
    expect(routeTranscript("привет", { text: false, commands: false }, commands)).toEqual({ type: "ignore" })
  })

  test("dictation inserts normalized text when only text mode is on", () => {
    expect(routeTranscript("  много   пробелов  ", { text: true, commands: false }, commands)).toEqual({
      type: "insert",
      text: "много пробелов",
    })
    // A command name stays plain dictation while command mode is off.
    expect(routeTranscript("models", { text: true, commands: false }, commands)).toEqual({
      type: "insert",
      text: "models",
    })
  })

  test("command mode sends plain messages and resolves commands like typed input", () => {
    expect(routeTranscript("привет как дела", { text: false, commands: true }, commands)).toEqual({
      type: "send",
      text: "привет как дела",
    })
    expect(routeTranscript("/reload now", { text: false, commands: true }, commands)).toEqual({
      type: "command",
      name: "reload",
      input: "now",
    })
    expect(routeTranscript("Models", { text: false, commands: true }, commands)).toEqual({
      type: "command",
      name: "models",
      input: "",
    })
    expect(routeTranscript("resume", { text: false, commands: true }, commands)).toEqual({
      type: "command",
      name: "resume",
      input: "",
    })
    // An unknown slash is still forwarded, like Enter with the autocomplete closed.
    expect(routeTranscript("/mystery", { text: false, commands: true }, commands)).toEqual({
      type: "command",
      name: "mystery",
      input: "",
    })
  })

  test("with both modes on commands run and everything else stays dictation", () => {
    expect(routeTranscript("reload", { text: true, commands: true }, commands)).toEqual({
      type: "command",
      name: "reload",
      input: "",
    })
    expect(routeTranscript("/models", { text: true, commands: true }, commands)).toEqual({
      type: "command",
      name: "models",
      input: "",
    })
    expect(routeTranscript("обычная фраза", { text: true, commands: true }, commands)).toEqual({
      type: "insert",
      text: "обычная фраза",
    })
  })

  test("natural phrases resolve to commands through verbs and spoken aliases", () => {
    const known = new Set(["sessions", "new", "help", "models"])
    expect(routeTranscript("открой сессии", { text: false, commands: true }, known)).toEqual({
      type: "command",
      name: "sessions",
      input: "",
    })
    expect(routeTranscript("покажи список сессий", { text: false, commands: true }, known)).toEqual({
      type: "command",
      name: "sessions",
      input: "",
    })
    expect(routeTranscript("открой мне новый чат", { text: false, commands: true }, known)).toEqual({
      type: "command",
      name: "new",
      input: "",
    })
    expect(routeTranscript("open help", { text: false, commands: true }, known)).toEqual({
      type: "command",
      name: "help",
      input: "",
    })
    expect(routeTranscript("нужно показать модели", { text: true, commands: true }, known)).toEqual({
      type: "command",
      name: "models",
      input: "",
    })
    // Unknown words after the verb stay an ordinary message or dictation.
    expect(routeTranscript("сделай это", { text: false, commands: true }, known)).toEqual({
      type: "send",
      text: "сделай это",
    })
    expect(routeTranscript("сделай это", { text: true, commands: true }, known)).toEqual({
      type: "insert",
      text: "сделай это",
    })
    // Aliases never fire for commands that do not exist in this keymap.
    expect(routeTranscript("открой сессии", { text: false, commands: true }, new Set(["help"]))).toEqual({
      type: "send",
      text: "открой сессии",
    })
  })
})
