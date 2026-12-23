import { TextareaRenderable } from "@opentui/core"
import { expect, test } from "bun:test"
import type { EngineEvent, VoiceEngineFactory, VoiceEngineHandlers } from "../src/voice/engine"
import { resetVoiceState, setVoiceEngineFactory, voiceModes, voicePhase, voicePtt } from "../src/voice/state"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { directory, json } from "./fixture/tui-client"

function fakeEngine() {
  let handlers: VoiceEngineHandlers | undefined
  let starts = 0
  let stops = 0
  let flushes = 0
  const factory: VoiceEngineFactory = (next) => {
    handlers = next
    return {
      start: () => {
        starts += 1
        queueMicrotask(() =>
          handlers?.onEvent({ type: "ready", language: "ru-RU", display: "Fixture", available: [] }),
        )
      },
      stop: () => {
        stops += 1
      },
      flush: () => {
        flushes += 1
      },
    }
  }
  return {
    factory,
    emit: (event: EngineEvent) => handlers?.onEvent(event),
    starts: () => starts,
    stops: () => stops,
    flushes: () => flushes,
  }
}

test("/voice toggles dictation and commands and routes phrases like typed input", async () => {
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
    await setup.ready
    // The composer must exist and hold focus before typing; on a slow session load
    // keystrokes sent earlier land nowhere and are lost.
    await setup.waitForFrame((frame) => frame.includes("Build · first model Demo"))
    await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)

    // /voice opens the menu with both modes off.
    setup.mockInput.typeText("/voice")
    await setup.waitForFrame((frame) => frame.includes("/voice"))
    setup.mockInput.pressEnter()
    await setup.waitForFrame((frame) => frame.includes("Voice text input") && frame.includes("Voice input is off"))

    // Enter toggles the first mode: the engine starts and the menu reports the listening state.
    setup.mockInput.pressEnter()
    await setup.waitFor(() => voiceModes().text)
    await setup.waitForFrame((frame) => frame.includes("Listening · (ru-RU)"))
    expect(engine.starts()).toBe(1)

    // Toggling it back off stops the engine again, and on once more restarts it.
    setup.mockInput.pressEnter()
    await setup.waitFor(() => !voiceModes().text)
    await setup.waitFor(() => voicePhase() === "off")
    expect(engine.stops()).toBeGreaterThanOrEqual(1)
    setup.mockInput.pressEnter()
    await setup.waitFor(() => voiceModes().text)
    await setup.waitFor(() => voicePhase() === "listening")

    // The second mode turns on without restarting a listening engine.
    setup.mockInput.pressKey("n", { ctrl: true })
    setup.mockInput.pressEnter()
    await setup.waitFor(() => voiceModes().commands)
    expect(voiceModes().text).toBe(true)
    expect(engine.starts()).toBe(2)

    // Dictation lands in the prompt without being sent.
    engine.emit({ type: "result", text: "hello voice", confidence: 0.9 })
    await setup.renderOnce()

    // An exact command name spoken in command mode runs like typed input,
    // and the dictated text that was waiting in the prompt survives it.
    engine.emit({ type: "result", text: "models", confidence: 0.9 })
    await setup.waitForFrame((frame) => frame.includes("Select model"))
    setup.mockInput.pressEscape()
    await setup.waitForFrame((frame) => !frame.includes("Select model"))
    await setup.waitForFrame((frame) => frame.includes("hello voice") && frame.includes("voice·tc"))
    expect(voicePhase()).toBe("listening")

    // Auto-send: a dictated phrase with no dialog open goes out after 3 s of silence.
    engine.emit({ type: "result", text: "auto send me", confidence: 0.9 })
    await setup.waitForFrame((frame) => frame.includes("auto send me"))
    const until = Date.now() + 8000
    let autoSent = false
    while (Date.now() < until) {
      await setup.renderOnce()
      // After the send the phrase may still be visible as the admitted message in the chat;
      // only the composer rows (right below "compose") prove it left the prompt.
      const lines = setup.captureCharFrame().split("\n")
      const composeAt = lines.findIndex((row) => row.includes("compose"))
      const composing =
        composeAt >= 0 && lines.slice(composeAt, composeAt + 8).some((row) => row.includes("auto send me"))
      if (promptPosts > 0 && !composing) {
        autoSent = true
        break
      }
      await Bun.sleep(200)
    }
    expect(autoSent).toBe(true)
    expect(promptPosts).toBeGreaterThan(0)

    // Push-to-talk: F7 starts a recording session, the second press cuts the phrase
    // exactly as spoken and closes the session.
    setup.mockInput.pressKey("F7")
    await setup.waitFor(() => voicePtt() === "recording")
    engine.emit({ type: "result", text: "ptt dictated task", confidence: 0.9 })
    await setup.waitForFrame((frame) => frame.includes("ptt dictated task"))
    setup.mockInput.pressKey("F7")
    await setup.waitFor(() => voicePtt() === "finalizing")
    expect(engine.flushes()).toBeGreaterThan(0)
    engine.emit({ type: "result", text: "ptt second part", confidence: 0.9 })
    await setup.waitFor(() => voicePtt() === "off")
    // Always-on modes keep the engine alive after the recording.
    expect(voicePhase()).toBe("listening")
  } finally {
    resetVoiceState()
  }
})
