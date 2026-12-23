import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import {
  audioDevicesScript,
  commonSpeechLanguages,
  ensureWhisperEngineScript,
  parseEngineLine,
  whisperEngineScript,
  whisperEngineScriptPath,
} from "../src/voice/engine"
import { routeTranscript } from "../src/voice/routing"

describe("voice engine protocol", () => {
  test("parses every recognizer event", () => {
    expect(
      parseEngineLine('{"type":"ready","language":"ru-RU","display":"small","items":[{"language":"ru-RU","display":"Russian"}]}'),
    ).toEqual({
      type: "ready",
      language: "ru-RU",
      display: "small",
      available: [{ language: "ru-RU", display: "Russian" }],
    })
    expect(parseEngineLine('{"type":"ready","language":"auto"}')).toEqual({
      type: "ready",
      language: "auto",
      display: "auto",
      available: [],
    })
    expect(parseEngineLine('{"type":"result","text":"привет","confidence":0.87}')).toEqual({
      type: "result",
      text: "привет",
      confidence: 0.87,
    })
    expect(parseEngineLine('{"type":"rejected","text":""}')).toEqual({ type: "rejected", text: "" })
    expect(parseEngineLine('{"type":"error","message":"no microphone"}')).toEqual({
      type: "error",
      message: "no microphone",
    })
    expect(parseEngineLine('{"type":"status","code":"download","percent":42}')).toEqual({
      type: "status",
      code: "download",
      percent: 42,
    })
    expect(parseEngineLine('{"type":"status","code":"loading"}')).toEqual({ type: "status", code: "loading" })
    expect(parseEngineLine('{"type":"status","code":"mystery"}')).toBeUndefined()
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

  test("ships an ASCII-only Whisper engine script wired for mic, wav tests and stop", () => {
    expect([...whisperEngineScript].every((character) => character.charCodeAt(0) < 128)).toBe(true)
    expect(whisperEngineScript).toContain("faster_whisper")
    expect(whisperEngineScript).toContain("WhisperModel")
    expect(whisperEngineScript).toContain("InputStream")
    expect(whisperEngineScript).toContain("transcribe")
    expect(whisperEngineScript).toContain("UF0RS_VOICE_LANG")
    expect(whisperEngineScript).toContain("UF0RS_VOICE_WAV")
    expect(whisperEngineScript).toContain("UF0RS_VOICE_MODEL")
    expect(whisperEngineScript).toContain('"stop"')
    expect(whisperEngineScript).toContain('"flush"')
    expect(whisperEngineScript).toContain("flush_requested")
    expect(whisperEngineScript).toContain("BEAM_SIZE")
    expect(whisperEngineScript).toContain("RECENT_KEEP_MS")
    expect(whisperEngineScript).toContain("nonlocal sticky")
    expect(whisperEngineScript).toContain("language_probability")
    expect(whisperEngineScript).toContain("NOISE_FACTOR")
  })

  test("writes the Whisper engine script to a stable path", () => {
    const file = ensureWhisperEngineScript()
    expect(file).toBe(whisperEngineScriptPath())
    expect(fs.readFileSync(file, "utf8")).toBe(whisperEngineScript)
    expect(ensureWhisperEngineScript()).toBe(file)
  })

  test("ships an ASCII-only microphone helper with enumeration and default switching", () => {
    expect([...audioDevicesScript].every((character) => character.charCodeAt(0) < 128)).toBe(true)
    expect(audioDevicesScript).toContain("IMMDeviceEnumerator")
    expect(audioDevicesScript).toContain("EnumAudioEndpoints")
    expect(audioDevicesScript).toContain("SetDefaultEndpoint")
    expect(audioDevicesScript).toContain("PolicyConfigClient")
    expect(audioDevicesScript).toContain("FriendlyNameKey")
  })

  test("the language menu covers the requested languages and stays inside Whisper's set", () => {
    expect(commonSpeechLanguages).toContain("ru-RU")
    expect(commonSpeechLanguages).toContain("en-US")
    expect(commonSpeechLanguages).toContain("fr-FR")
    expect(commonSpeechLanguages).toContain("kk-KZ")
    for (const language of commonSpeechLanguages) {
      expect(language).toMatch(/^[a-z]{2,3}-[A-Z]{2}$/)
    }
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
    // Whisper clips short phrases ("открой сесси"); a prefix still resolves.
    expect(routeTranscript("открой сесси", { text: false, commands: true }, known)).toEqual({
      type: "command",
      name: "sessions",
      input: "",
    })
    expect(routeTranscript("моде", { text: false, commands: true }, known)).toEqual({
      type: "command",
      name: "models",
      input: "",
    })
    // Short leftovers stay messages instead of guessing.
    expect(routeTranscript("се", { text: false, commands: true }, known)).toEqual({
      type: "send",
      text: "се",
    })
  })
})
