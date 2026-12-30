import { createSignal } from "solid-js"
import {
  defaultVoiceEngineFactory,
  isVoiceSupported,
  type EngineEvent,
  type VoiceEngineFactory,
  type VoiceEngineHandle,
} from "./engine"

export type VoicePhase = "off" | "starting" | "listening" | "error"

const [voicePhase, setVoicePhase] = createSignal<VoicePhase>("off")
const [voiceError, setVoiceError] = createSignal("")
const [voiceStatus, setVoiceStatus] = createSignal<{ readonly code: string; readonly percent?: number } | undefined>(
  undefined,
)

type VoiceSink = (event: EngineEvent) => void

const READY_TIMEOUT = 300_000 // covers the one-time model download on a fresh machine
const MAX_RESTARTS = 3
// Missing Python or libraries never fix themselves: fail at once and let the setup
// dialog offer the fix instead of burning retry attempts on an impossible start.
const TOOLCHAIN_ERROR = /Python is required|No module named/

let sink: VoiceSink | undefined
let factory: VoiceEngineFactory = defaultVoiceEngineFactory
let engine: VoiceEngineHandle | undefined
let readyTimer: ReturnType<typeof setTimeout> | undefined
let retryTimer: ReturnType<typeof setTimeout> | undefined
let restarts = 0
// Bumped on every full stop so events from a dying engine can never touch the new state.
let generation = 0

/** Receives recognized phrases for insertion into the prompt; registered by the TUI plugin. */
export function setVoiceSink(next: VoiceSink | undefined): void {
  sink = next
}

/** Removes a sink only when it is still the active one, so plugin reloads cannot clear a newer sink. */
export function clearVoiceSink(handler: VoiceSink): void {
  if (sink === handler) sink = undefined
}

/** Replaces the engine implementation; used by tests to run without a microphone. */
export function setVoiceEngineFactory(next: VoiceEngineFactory | undefined): void {
  factory = next ?? defaultVoiceEngineFactory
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
function stopVoice(): void {
  generation += 1
  clearTimers()
  restarts = 0
  setVoicePhase("off")
  setVoiceError("")
  setVoiceStatus(undefined)
  engine?.stop()
  engine = undefined
}

function spawnVoice(): void {
  if (readyTimer) {
    clearTimeout(readyTimer)
    readyTimer = undefined
  }
  setVoicePhase("starting")
  const mine = ++generation
  engine = factory({
    onEvent: (event) => {
      if (mine === generation) handleEvent(event)
    },
    onExit: (code, stderr) => {
      if (mine === generation) handleExit(code, stderr)
    },
  })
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
      sink?.(event)
      return
    case "rejected":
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
  if (TOOLCHAIN_ERROR.test(stderr)) {
    setVoicePhase("error")
    setVoiceError(describeExit(code, stderr))
    return
  }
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
  factory = defaultVoiceEngineFactory
}

export { voicePhase, voiceError, voiceStatus }
