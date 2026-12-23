import { TextareaRenderable } from "@opentui/core"
import { expect, test } from "bun:test"
import type { EngineEvent, VoiceEngineFactory, VoiceEngineHandlers } from "../src/voice/engine"
import { resetVoiceState, setVoiceEngineFactory, voicePhase } from "../src/voice/state"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { directory, json } from "./fixture/tui-client"

// A controllable stand-in for the Python engine: start() stays silent until the test says
// "ready", so the loading state, the ready handshake and the resume/flush protocol are all
// observable without a microphone.
function fakeEngine() {
  let handlers: VoiceEngineHandlers | undefined
  let starts = 0
  let stops = 0
  let resumes = 0
  let flushes = 0
  const factory: VoiceEngineFactory = (next) => {
    handlers = next
    return {
      start: () => {
        starts += 1
      },
      stop: () => {
        stops += 1
      },
      resume: () => {
        resumes += 1
      },
      flush: () => {
        flushes += 1
      },
    }
  }
  return {
    factory,
    emit: (event: EngineEvent) => handlers?.onEvent(event),
    ready: () => handlers?.onEvent({ type: "ready", language: "ru-RU", display: "Fixture", available: [] }),
    starts: () => starts,
    stops: () => stops,
    resumes: () => resumes,
    flushes: () => flushes,
  }
}

test(
  "the microphone button records on demand and never sends on its own",
  async () => {
    const t0 = performance.now()
    const tick = (step: string) => console.log(`[vm] ${((performance.now() - t0) / 1000).toFixed(1)}s ${step}`)
    resetVoiceState()
    const engine = fakeEngine()
    setVoiceEngineFactory(engine.factory)
    let promptPosts = 0
    await using state = await tmpdir()
    const location = { directory, project: { id: "project", directory, canonical: directory } }
    const session = {
      id: `ses_${crypto.randomUUID()}`,
      projectID: "project",
      title: "Voice fixture",
      agent: "build",
      model: { providerID: "demo", id: "first" },
      location: { directory },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 0, updated: 0 },
    }
    await using setup = await createAppFixture({
      state: state.path,
      config: { animations: false, keybinds: { "voice.record": "f7" } },
      args: { sessionID: session.id },
      fetch: async (url, request) => {
        if (url.pathname === "/api/location") return json(location)
        if (url.pathname === "/api/agent")
          return json({
            location,
            data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }],
          })
        if (url.pathname === "/api/provider") return json({ location, data: [{ id: "demo", name: "Demo" }] })
        if (url.pathname === "/api/model")
          return json({
            location,
            data: [
              {
                id: "first",
                providerID: "demo",
                name: "first model",
                variants: [],
                cost: [],
                time: { released: 0 },
              },
            ],
          })
        if (url.pathname === "/api/command") return json({ location, data: [] })
        if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
        if (url.pathname === `/api/session/${session.id}/prompt` && request.method === "POST") {
          const body = await request.json()
          promptPosts += 1
          return json({
            data: {
              id: body.id,
              sessionID: session.id,
              type: "user",
              time: { created: 10 },
              payload: { text: body.text },
              delivery: "steer",
            },
          })
        }
        if (/^\/api\/session\/[^/]+\/(message|inbox|permission)$/.test(url.pathname))
          return json({ data: [], cursor: {} })
        const type = url.pathname.match(/^\/api\/session\/[^/]+\/(agent|model|command)$/)?.[1]
        if (type) return request.method === "GET" ? json({ data: [] }) : new Response(null, { status: 204 })
        return undefined
      },
    })
    try {
      tick("awaiting ready")
      await setup.ready
      tick("ready, awaiting first frame")
      // The composer must exist and hold focus before typing; on a slow session load
      // keystrokes sent earlier land nowhere and are lost.
      await setup.waitForFrame((frame) => frame.includes("Build · first model Demo"))
      await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)
      tick("focused")

      // Off by default: nothing was started and the button just sits idle in the footer,
      // drawn as a bordered chip rather than plain text.
      await setup.renderOnce()
      expect(voicePhase()).toBe("off")
      expect(engine.starts()).toBe(0)
      expect(setup.captureCharFrame()).toContain("│ voice │")
      tick("idle checked")

      // The menu holds settings only — the old always-on mode toggles are gone — and it
      // points at the button.
      setup.mockInput.typeText("/voice")
      await setup.waitForFrame((frame) => frame.includes("/voice"))
      setup.mockInput.pressEnter()
      await setup.waitForFrame((frame) => frame.includes("Recognition language"))
      expect(setup.captureCharFrame()).toContain("Press the microphone button to record")
      expect(setup.captureCharFrame()).not.toContain("Voice text input")
      setup.mockInput.pressEscape()
      await setup.waitForFrame((frame) => !frame.includes("Recognition language"))
      await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)
      tick("menu checked")

      // First press starts the engine (loading state); a second press cancels it.
      setup.mockInput.pressKey("F7")
      await setup.waitFor(() => voicePhase() === "starting")
      expect(engine.starts()).toBe(1)
      setup.mockInput.pressKey("F7")
      await setup.waitFor(() => voicePhase() === "off")
      expect(engine.stops()).toBe(1)
      tick("cancel checked")

      // Press again: the engine loads, "ready" opens the microphone and the button turns
      // into the recording state.
      setup.mockInput.pressKey("F7")
      await setup.waitFor(() => voicePhase() === "starting")
      expect(engine.starts()).toBe(2)
      engine.ready()
      await setup.waitFor(() => voicePhase() === "listening")
      expect(engine.resumes()).toBe(1)
      await setup.waitForFrame((frame) => frame.includes("● recording"))
      tick("recording shown")

      // Dictation lands in the prompt and stays there.
      engine.emit({ type: "result", text: "hello voice", confidence: 0.9 })
      await setup.waitForFrame((frame) => frame.includes("hello voice"))
      expect(promptPosts).toBe(0)
      tick("first insert")

      // The second press flushes the phrase (mic closed) and returns the button to idle.
      setup.mockInput.pressKey("F7")
      await setup.waitFor(() => voicePhase() === "off")
      expect(engine.flushes()).toBe(1)
      tick("stopped")

      // Nothing ever sends on its own: wait past the old three-second auto-send window.
      // A send would POST to the fixture regardless of rendering, so plain sleep suffices.
      await Bun.sleep(3600)
      await setup.renderOnce()
      expect(promptPosts).toBe(0)
      expect(setup.captureCharFrame()).toContain("hello voice")
      tick("no auto-send")

      // The warm engine reopens the microphone on the next press without respawning.
      setup.mockInput.pressKey("F7")
      await setup.waitFor(() => voicePhase() === "listening")
      expect(engine.resumes()).toBe(2)
      expect(engine.starts()).toBe(2)
      engine.emit({ type: "result", text: "second phrase", confidence: 0.9 })
      await setup.waitForFrame((frame) => frame.includes("second phrase"))
      setup.mockInput.pressKey("F7")
      await setup.waitFor(() => voicePhase() === "off")
      expect(engine.flushes()).toBe(2)
      expect(promptPosts).toBe(0)
      tick("done")
    } finally {
      tick("disposing")
      resetVoiceState()
    }
  },
  // The suite shares one process: give the fixture slack under load while still catching
  // a real hang well before it stalls the run.
  90_000,
)
