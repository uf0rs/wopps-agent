import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import {
  diagnoseVoiceSetup,
  ensureWhisperEngineScript,
  parseEngineLine,
  parseMissingModules,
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
    // A cough or room noise must not reach the prompt: repetitive filler ("uuuu") and
    // low-confidence noise decode to a rejection instead of a result.
    expect(whisperEngineScript).toContain("def is_repetitive")
    expect(whisperEngineScript).toContain("not is_repetitive(text)")
    expect(whisperEngineScript).toContain("SPEECH_MIN_CONFIDENCE = 0.30")
  })

  test("writes the Whisper engine script to a stable path", () => {
    const file = ensureWhisperEngineScript()
    expect(file).toBe(whisperEngineScriptPath())
    expect(fs.readFileSync(file, "utf8")).toBe(whisperEngineScript)
    expect(ensureWhisperEngineScript()).toBe(file)
  })

  test("the setup probe reports only known missing modules", () => {
    expect(parseMissingModules("")).toEqual([])
    expect(parseMissingModules("\n ")).toEqual([])
    expect(parseMissingModules("faster_whisper sounddevice")).toEqual(["faster_whisper", "sounddevice"])
    expect(parseMissingModules("faster_whisper  numpy")).toEqual(["faster_whisper", "numpy"])
    expect(parseMissingModules("bogus_module other")).toEqual([])
  })

  test("the setup diagnosis always reports a coherent toolchain status", async () => {
    const status = await diagnoseVoiceSetup()
    expect(typeof status.python).toBe("boolean")
    if (!status.python) expect(status.missing).toEqual([])
    for (const name of status.missing) {
      expect(["faster_whisper", "sounddevice", "numpy"]).toContain(name)
    }
  })
})
