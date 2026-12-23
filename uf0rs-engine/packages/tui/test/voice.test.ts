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

  test("ships an ASCII-only Whisper engine script whose microphone only opens on resume", () => {
    expect([...whisperEngineScript].every((character) => character.charCodeAt(0) < 128)).toBe(true)
    expect(whisperEngineScript).toContain("faster_whisper")
    expect(whisperEngineScript).toContain("WhisperModel")
    expect(whisperEngineScript).toContain("InputStream")
    expect(whisperEngineScript).toContain("transcribe")
    expect(whisperEngineScript).toContain("UF0RS_VOICE_LANG")
    expect(whisperEngineScript).toContain("UF0RS_VOICE_WAV")
    expect(whisperEngineScript).toContain("UF0RS_VOICE_MODEL")
    // The record button protocol: resume opens the microphone, flush cuts the phrase and
    // closes it again, stop shuts the engine down. Nothing runs before a resume.
    expect(whisperEngineScript).toContain('"stop"')
    expect(whisperEngineScript).toContain('"flush"')
    expect(whisperEngineScript).toContain('"resume"')
    expect(whisperEngineScript).toContain("flush_requested")
    expect(whisperEngineScript).toContain("resume_requested")
    expect(whisperEngineScript).toContain("def open_mic")
    expect(whisperEngineScript).toContain("def close_mic")
    // Ready is emitted with the stream still closed: the only open_mic() call site sits
    // behind it, inside the resume branch of the main loop.
    const ready = whisperEngineScript.lastIndexOf('emit({"type": "ready", "language": language or "auto"')
    const openCall = whisperEngineScript.lastIndexOf("open_mic()")
    expect(ready).toBeGreaterThan(-1)
    expect(openCall).toBeGreaterThan(ready)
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
