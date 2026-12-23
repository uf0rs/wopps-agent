import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { resetVoiceState, voiceError, voicePhase, voiceStatus } from "../src/voice/state"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { directory, json } from "./fixture/tui-client"

const pythonAvailable = spawnSync("python", ["--version"], { windowsHide: true }).status === 0

// Proves the full chain the user actually exercises: record button -> real Python process ->
// Whisper model -> phrase in the prompt, with the microphone closed again afterwards and no
// message ever sent. The utterance comes from offline Windows TTS, so the test needs no
// network and no microphone.
test("/rec records through the real Python Whisper engine and inserts without sending", async () => {
  if (!pythonAvailable) return

  const scratch = path.join(os.tmpdir(), "uf0rs-voice")
  fs.mkdirSync(scratch, { recursive: true })
  const wav = path.join(scratch, "e2e-utterance.wav")
  const ps1 = path.join(scratch, "e2e-tts.ps1")
  fs.writeFileSync(
    ps1,
    [
      "Add-Type -AssemblyName System.Speech",
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      `$s.SetOutputToWaveFile("${wav.replace(/\\/g, "\\\\")}")`,
      '$s.Speak("hello world")',
      "$s.Dispose()",
    ].join("\n"),
    "ascii",
  )
  const tts = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1], {
    windowsHide: true,
    encoding: "utf8",
  })
  expect(tts.status).toBe(0)
  expect(fs.existsSync(wav)).toBe(true)

  process.env.UF0RS_VOICE_WAV = wav
  // Pin the small model: it is always cached and the e2e must not pull the large default.
  process.env.UF0RS_VOICE_MODEL = "small"
  resetVoiceState()
  let promptPosts = 0
  await using state = await tmpdir()
  const location = { directory, project: { id: "project", directory, canonical: directory } }
  const session = {
    id: `ses_${crypto.randomUUID()}`,
    projectID: "project",
    title: "Voice e2e fixture",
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
        return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/provider") return json({ location, data: [{ id: "demo", name: "Demo" }] })
      if (url.pathname === "/api/model")
        return json({
          location,
          data: [{ id: "first", providerID: "demo", name: "first model", variants: [], cost: [], time: { released: 0 } }],
        })
      if (url.pathname === "/api/command") return json({ location, data: [] })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/prompt` && request.method === "POST") {
        await request.json()
        promptPosts += 1
        return json({ data: { id: "prompt", sessionID: session.id, type: "user", time: { created: 10 }, payload: {}, delivery: "steer" } })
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
    await setup.waitForFrame((frame) => frame.includes("Build · first model Demo"))
    await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)

    // The microphone is off until the button is pressed.
    expect(voicePhase()).toBe("off")

    // Press once: the engine spawns and loads the model; "ready" opens the microphone and
    // the wav (standing in for the utterance) is decoded into the prompt.
    setup.mockInput.pressKey("F7")
    await setup.waitFor(() => voicePhase() === "starting")

    const deadline = Date.now() + 90_000
    let transcribed = false
    let tick = 0
    while (Date.now() < deadline) {
      await setup.renderOnce()
      const frame = setup.captureCharFrame().toLowerCase()
      if (frame.includes("hello") && frame.includes("world")) {
        transcribed = true
        break
      }
      if (tick++ % 12 === 0) {
        console.log("poll:", voicePhase(), JSON.stringify(voiceStatus()), JSON.stringify(voiceError()))
      }
      await Bun.sleep(250)
    }
    if (!transcribed) console.log("FINAL FRAME:\n" + setup.captureCharFrame())
    expect(transcribed).toBe(true)
    expect(voicePhase()).toBe("listening")

    // The phrase sits in the prompt; nothing was sent on its own.
    expect(promptPosts).toBe(0)

    // Press again: the phrase is flushed and the microphone closes for good.
    setup.mockInput.pressKey("F7")
    await setup.waitFor(() => voicePhase() === "off")
    expect(promptPosts).toBe(0)
    expect(setup.captureCharFrame().toLowerCase()).toContain("hello")
  } finally {
    resetVoiceState()
    delete process.env.UF0RS_VOICE_WAV
    delete process.env.UF0RS_VOICE_MODEL
  }
})
