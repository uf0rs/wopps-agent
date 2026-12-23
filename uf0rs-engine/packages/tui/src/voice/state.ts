import { createSignal } from "solid-js"
import {
  defaultVoiceEngineFactory,
  isVoiceSupported,
  type EngineEvent,
  type Recognizer,
  type VoiceEngineFactory,
  type VoiceEngineHandle,
} from "./engine"

export type VoicePhase = "off" | "starting" | "listening" | "error"

/** Durable voice preferences shared with the plugin storage store. */
export interface VoicePersisted {
  lang: string
  device: string
  /** Recognition quality: "" (small, fast) or "medium" (accurate, slower). */
  model: string
}

const [voicePhase, setVoicePhase] = createSignal<VoicePhase>("off")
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
let restarts = 0
// Bumped on every full stop so events from a dying engine can never touch the new state.
let generation = 0
let testResolve: ((phrase: string | undefined) => void) | undefined
let testTimer: ReturnType<typeof setTimeout> | undefined
let testOwnsSession = false

/** Receives recognized phrases for insertion into the prompt; registered by the TUI plugin. */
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

/** Loads persisted preferences without touching the microphone. */
export function initVoiceState(prefs: VoicePersisted): void {
  setVoiceLangPref(prefs.lang)
  setVoiceDevicePref(prefs.device)
  setVoiceModelPref(prefs.model ?? "")
}

function save(): void {
  persist?.({ lang: voiceLangPref(), device: voiceDevicePref(), model: voiceModelPref() })
}

/**
 * The record button: press once to open the microphone and start capturing, press again to
 * cut the phrase being said and close it. The microphone is off by default and never listens
 * between sessions — recording exists only while a press holds it open.
 */
export function toggleVoiceRecording(): void {
  const phase = voicePhase()
  if (phase === "listening" || phase === "starting") haltRecording()
  else startRecording()
}

function startRecording(): void {
  if (!isVoiceSupported()) {
    setVoicePhase("error")
    setVoiceError("unsupported")
    return
  }
  setVoiceError("")
  if (engine) {
    // Warm engine: the model is loaded, open the microphone right away.
    engine.resume()
    setVoicePhase("listening")
    return
  }
  spawnVoice()
}

/** Ends the recording session: flushes the phrase being said, or cancels an engine still loading. */
function haltRecording(): void {
  const phase = voicePhase()
  if (phase === "listening") {
    setVoicePhase("off")
    engine?.flush()
  } else if (phase === "starting") {
    stopVoice()
  }
}

/** Stops the engine for good: the microphone is closed and the model is released. */
export function stopVoice(): void {
  generation += 1
  clearTimers()
  restarts = 0
  // A full stop owns the session; a pending test resolves as "nothing heard" without
  // trying to halt what is already ending.
  if (testTimer) {
    clearTimeout(testTimer)
    testTimer = undefined
  }
  const pendingTest = testResolve
  testResolve = undefined
  testOwnsSession = false
  setVoicePhase("off")
  setVoiceLanguage("")
  setVoiceStatus(undefined)
  engine?.stop()
  engine = undefined
  pendingTest?.(undefined)
}

/** Restarts the engine so a language, device or quality change takes effect. */
export function restartVoice(): void {
  const phase = voicePhase()
  if (phase !== "starting" && phase !== "listening" && !engine) return
  stopVoice()
  if (phase === "listening" || phase === "starting") startRecording()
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
 * Arms a one-shot microphone test: the next recognized phrase resolves the promise, a
 * rejection or the timeout resolves it with undefined, and the result never reaches the
 * prompt. When the test had to open the microphone itself, it closes it again afterwards.
 */
export function armVoiceTest(ms = TEST_TIMEOUT): Promise<string | undefined> {
  settleTest(undefined)
  return new Promise((resolve) => {
    testResolve = resolve
    testOwnsSession = voicePhase() === "off" || voicePhase() === "error"
    testTimer = setTimeout(() => settleTest(undefined), ms)
    if (testOwnsSession) startRecording()
  })
}

function settleTest(phrase: string | undefined): void {
  if (!testResolve) return
  if (testTimer) {
    clearTimeout(testTimer)
    testTimer = undefined
  }
  const resolve = testResolve
  testResolve = undefined
  const owned = testOwnsSession
  testOwnsSession = false
  resolve(phrase)
  // The test borrowed the microphone: give it back by ending the session it started.
  if (owned) haltRecording()
}

function spawnVoice(): void {
  if (readyTimer) {
    clearTimeout(readyTimer)
    readyTimer = undefined
  }
  setVoicePhase("starting")
  const mine = ++generation
  engine = factory(
    {
      onEvent: (event) => {
        if (mine === generation) handleEvent(event)
      },
      onExit: (code, stderr) => {
        if (mine === generation) handleExit(code, stderr)
      },
    },
    { lang: voiceLangPref() || undefined, model: voiceModelPref() || undefined },
  )
  engine.start()
  readyTimer = setTimeout(() => {
    readyTimer = undefined
    if (voicePhase() !== "starting" || mine !== generation) return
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
      // The model is warm now: open the microphone unless the press was cancelled meanwhile.
      if (voicePhase() === "starting") {
        engine?.resume()
        setVoicePhase("listening")
      }
      return
    case "error":
      setVoiceError(event.message)
      setVoicePhase("error")
      return
    case "result":
      setVoiceLastPhrase(event.text)
      if (testResolve) {
        settleTest(event.text)
        return
      }
      sink?.(event)
      return
    case "rejected":
      if (testResolve) {
        settleTest(undefined)
        return
      }
      sink?.(event)
      return
  }
}

function handleExit(code: number | null, stderr: string): void {
  engine = undefined
  const phase = voicePhase()
  // A deliberate stop or an already reported failure owns the state; an idle engine that
  // died simply goes away so the next press spawns a fresh one.
  if (phase === "off" || phase === "error") return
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
  sink = undefined
  persist = undefined
  factory = defaultVoiceEngineFactory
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
  voiceLanguage,
  voiceError,
  voiceLastPhrase,
  voiceAvailable,
  voiceLangPref,
  voiceDevicePref,
  voiceModelPref,
  voiceStatus,
}
