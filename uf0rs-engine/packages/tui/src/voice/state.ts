import { createSignal } from "solid-js"
import {
  defaultVoiceEngineFactory,
  isVoiceSupported,
  type EngineEvent,
  type Recognizer,
  type VoiceEngineFactory,
  type VoiceEngineHandle,
} from "./engine"
import type { VoiceModes } from "./routing"

export type VoicePhase = "off" | "starting" | "listening" | "error"

/** Durable voice preferences shared with the plugin storage store. */
export interface VoicePersisted {
  text: boolean
  commands: boolean
  lang: string
  device: string
  /** Recognition quality: "" (small, fast) or "medium" (accurate, slower). */
  model: string
}

const [voicePhase, setVoicePhase] = createSignal<VoicePhase>("off")
const [voiceModes, setVoiceModes] = createSignal<VoiceModes>({ text: false, commands: false })
const [voiceLanguage, setVoiceLanguage] = createSignal("")
const [voiceError, setVoiceError] = createSignal("")
const [voiceLastPhrase, setVoiceLastPhrase] = createSignal("")
const [voiceAvailable, setVoiceAvailable] = createSignal<readonly Recognizer[]>([])
const [voiceLangPref, setVoiceLangPref] = createSignal("")
const [voiceDevicePref, setVoiceDevicePref] = createSignal("")
const [voiceModelPref, setVoiceModelPref] = createSignal("")
const [voiceStatus, setVoiceStatus] = createSignal<{ readonly code: string; readonly percent?: number } | undefined>(
  undefined,
)
const [voicePtt, setVoicePtt] = createSignal<"off" | "recording" | "finalizing">("off")

type VoiceSink = (event: EngineEvent) => void

const READY_TIMEOUT = 300_000 // covers the one-time model download on a fresh machine
const MAX_RESTARTS = 3
const TEST_TIMEOUT = 20_000

let sink: VoiceSink | undefined
let persist: ((prefs: VoicePersisted) => void) | undefined
let factory: VoiceEngineFactory = defaultVoiceEngineFactory
let engine: VoiceEngineHandle | undefined
let readyTimer: ReturnType<typeof setTimeout> | undefined
let retryTimer: ReturnType<typeof setTimeout> | undefined
let pttTimer: ReturnType<typeof setTimeout> | undefined
let restarts = 0
let testResolve: ((phrase: string | undefined) => void) | undefined
let testTimer: ReturnType<typeof setTimeout> | undefined

/** Receives engine events after routing decisions; registered by the TUI plugin. */
export function setVoiceSink(next: VoiceSink | undefined): void {
  sink = next
}

/** Removes a sink only when it is still the active one, so plugin reloads cannot clear a newer sink. */
export function clearVoiceSink(handler: VoiceSink): void {
  if (sink === handler) sink = undefined
}

/** Persists preference changes through the plugin storage store. */
export function bindVoicePersistence(next: ((prefs: VoicePersisted) => void) | undefined): void {
  persist = next
}

/** Replaces the engine implementation; used by tests to run without a microphone. */
export function setVoiceEngineFactory(next: VoiceEngineFactory | undefined): void {
  factory = next ?? defaultVoiceEngineFactory
}

/** Loads persisted modes and preferences without touching the microphone. */
export function initVoiceState(prefs: VoicePersisted): void {
  setVoiceModes({ text: prefs.text, commands: prefs.commands })
  setVoiceLangPref(prefs.lang)
  setVoiceDevicePref(prefs.device)
  setVoiceModelPref(prefs.model ?? "")
}

function save(): void {
  persist?.({
    text: voiceModes().text,
    commands: voiceModes().commands,
    lang: voiceLangPref(),
    device: voiceDevicePref(),
    model: voiceModelPref(),
  })
}

export function startVoice(): void {
  if (voicePhase() === "starting" || voicePhase() === "listening") return
  if (!isVoiceSupported()) {
    setVoicePhase("error")
    setVoiceError("unsupported")
    return
  }
  restarts = 0
  spawnVoice()
}

export function stopVoice(): void {
  clearTimers()
  restarts = 0
  finishTest(undefined)
  setVoicePhase("off")
  setVoiceLanguage("")
  setVoiceStatus(undefined)
  engine?.stop()
  engine = undefined
}

/** Restarts a running engine so a language or device change takes effect. */
export function restartVoice(): void {
  if (voicePhase() !== "starting" && voicePhase() !== "listening") return
  stopVoice()
  startVoice()
}

/** Applies new modes, persists them and keeps the microphone in sync with them. */
export function applyVoiceModes(next: VoiceModes): VoiceModes {
  setVoiceModes(next)
  save()
  if (next.text || next.commands) startVoice()
  else stopVoice()
  return next
}

export function setVoiceMode(kind: keyof VoiceModes, value: boolean): VoiceModes {
  const current = voiceModes()
  const next: VoiceModes =
    kind === "text" ? { text: value, commands: current.commands } : { text: current.text, commands: value }
  return applyVoiceModes(next)
}

/** Picks the recognition language culture ("" = auto) and restarts a running engine. */
export function applyVoiceLang(lang: string): void {
  if (voiceLangPref() === lang) return
  setVoiceLangPref(lang)
  save()
  restartVoice()
}

/** Remembers the chosen microphone (the system default is switched by the caller). */
export function applyVoiceDevice(id: string): void {
  if (voiceDevicePref() === id) return
  setVoiceDevicePref(id)
  save()
  restartVoice()
}

/** Picks the recognition quality: "" (small, fast) or "medium" (accurate, slower). */
export function applyVoiceModel(model: string): void {
  if (voiceModelPref() === model) return
  setVoiceModelPref(model)
  save()
  restartVoice()
}

/**
 * Push-to-talk: the first press starts listening, the second cuts the phrase being said and
 * decodes it, so a dictated task arrives whole instead of being clipped by endpointing.
 */
export function toggleVoicePtt(): void {
  if (voicePtt() === "recording") {
    setVoicePtt("finalizing")
    engine?.flush()
    if (pttTimer) clearTimeout(pttTimer)
    // No result (silence, rejection, engine trouble) must not leave the button stuck.
    pttTimer = setTimeout(() => finishPtt(), 8000)
    return
  }
  if (voicePtt() === "finalizing") return
  setVoicePtt("recording")
  if (voicePhase() === "off" || voicePhase() === "error") startVoice()
}

function finishPtt(): void {
  if (voicePtt() === "off") return
  if (pttTimer) {
    clearTimeout(pttTimer)
    pttTimer = undefined
  }
  setVoicePtt("off")
  if (!voiceModes().text && !voiceModes().commands) stopVoice()
}

/**
 * Arms a one-shot microphone test: the next recognized phrase resolves the promise, a rejection
 * or the timeout resolves it with undefined, and the result never reaches the prompt. When no
 * mode is active the engine started for the test is stopped again afterwards.
 */
export function armVoiceTest(ms = TEST_TIMEOUT): Promise<string | undefined> {
  finishTest(undefined)
  return new Promise((resolve) => {
    testResolve = resolve
    testTimer = setTimeout(() => finishTest(undefined), ms)
    if (voicePhase() === "off" || voicePhase() === "error") startVoice()
  })
}

function finishTest(phrase: string | undefined): void {
  if (!testResolve) return
  if (testTimer) {
    clearTimeout(testTimer)
    testTimer = undefined
  }
  const resolve = testResolve
  testResolve = undefined
  resolve(phrase)
}

function spawnVoice(): void {
  if (readyTimer) {
    clearTimeout(readyTimer)
    readyTimer = undefined
  }
  setVoicePhase("starting")
  engine = factory({ onEvent: handleEvent, onExit: handleExit }, { lang: voiceLangPref() || undefined, model: voiceModelPref() || undefined })
  engine.start()
  readyTimer = setTimeout(() => {
    readyTimer = undefined
    if (voicePhase() !== "starting") return
    setVoicePhase("error")
    setVoiceError("Speech engine did not start")
    engine?.stop()
    engine = undefined
  }, READY_TIMEOUT)
}

function handleEvent(event: EngineEvent): void {
  switch (event.type) {
    case "status":
      setVoiceStatus({ code: event.code, percent: event.percent })
      return
    case "ready":
      restarts = 0
      if (readyTimer) {
        clearTimeout(readyTimer)
        readyTimer = undefined
      }
      setVoiceLanguage(event.language)
      setVoiceAvailable(event.available)
      setVoiceError("")
      setVoiceStatus(undefined)
      setVoicePhase("listening")
      return
    case "error":
      setVoiceError(event.message)
      setVoicePhase("error")
      return
    case "result":
      setVoiceLastPhrase(event.text)
      if (testResolve) {
        finishTest(event.text)
        return
      }
      // Sink first: with modes off the phrase still lands as PTT dictation, then the
      // recording session closes.
      sink?.(event)
      if (voicePtt() === "finalizing") finishPtt()
      return
    case "rejected":
      if (testResolve) {
        finishTest(undefined)
        return
      }
      sink?.(event)
      if (voicePtt() === "finalizing") finishPtt()
      return
  }
}

function handleExit(code: number | null, stderr: string): void {
  // A deliberate stop or an already reported failure owns the state; nothing to recover here.
  if (voicePhase() === "off" || voicePhase() === "error") return
  if (restarts < MAX_RESTARTS) {
    restarts += 1
    setVoicePhase("starting")
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      spawnVoice()
    }, restarts * 1000)
    return
  }
  setVoicePhase("error")
  setVoiceError(describeExit(code, stderr))
}

function describeExit(code: number | null, stderr: string): string {
  const detail = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .pop()
  return detail ? `Speech engine exited: ${detail}` : `Speech engine exited (code ${code ?? "unknown"})`
}

function clearTimers(): void {
  if (readyTimer) {
    clearTimeout(readyTimer)
    readyTimer = undefined
  }
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = undefined
  }
}

/** Restores every signal to its default; test-only. */
export function resetVoiceState(): void {
  stopVoice()
  if (pttTimer) {
    clearTimeout(pttTimer)
    pttTimer = undefined
  }
  setVoicePtt("off")
  sink = undefined
  persist = undefined
  factory = defaultVoiceEngineFactory
  setVoiceModes({ text: false, commands: false })
  setVoiceLanguage("")
  setVoiceError("")
  setVoiceLastPhrase("")
  setVoiceAvailable([])
  setVoiceLangPref("")
  setVoiceDevicePref("")
  setVoiceModelPref("")
  setVoiceStatus(undefined)
}

export {
  voicePhase,
  voiceModes,
  voiceLanguage,
  voiceError,
  voiceLastPhrase,
  voiceAvailable,
  voiceLangPref,
  voiceDevicePref,
  voiceModelPref,
  voiceStatus,
  voicePtt,
}
