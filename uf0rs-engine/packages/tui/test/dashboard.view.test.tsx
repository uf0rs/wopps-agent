import { expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { Global } from "@uf0rs/util/global"
import { Effect, FileSystem } from "effect"
import { createEventStream, createFetch } from "./fixture/tui-client"
import { tmpdir } from "./fixture/fixture"
import { takeDraft } from "../src/component/prompt/draft-stash"

test("dashboard opens from slash, walks its sections and returns", async () => {
  // Other app tests can leave a home draft in the process-wide stash.
  takeDraft(undefined)
  await using state = await tmpdir()
  const setup = await createTestRenderer({ width: 120, height: 36, kittyKeyboard: true })
  await setup.renderer.setupTerminal()
  setup.renderer.start()
  const calls = createFetch(() => undefined, createEventStream())
  const server = Bun.serve({ port: 0, idleTimeout: 0, fetch: (request) => calls.fetch(request) })
  const { run } = await import("../src/app")
  const task = Effect.runPromise(
    run({
      app: { name: "test", version: "test", channel: "test" },
      server: { endpoint: { url: server.url.toString() } },
      config: {
        get: async () => ({ animations: false, tabs: { mode: "off" } }),
        update: async () => ({}),
      },
      packages: { prepare: async () => ({ directory: "" }) },
      terminalHandoff: async () => ({ renderer: setup.renderer, mode: "dark", complete: () => {} }),
      args: {},
      log: () => {},
    }).pipe(Effect.provide(Global.layerWith({ state: state.path })), Effect.provide(FileSystem.layerNoop({}))),
  )
  try {
    await setup.waitForFrame((frame) => frame.includes("commands"))
    await setup.mockInput.typeText("/dashboard")
    await setup.waitForFrame((frame) => frame.includes("Developer Dashboard"))
    setup.mockInput.pressKey("RETURN")

    // The fixture directory is not a repository, so the panel reports that
    // honestly instead of inventing numbers.
    await setup.waitForFrame((frame) => frame.includes("Git Activity") && frame.includes("No git history"))
    expect(setup.captureCharFrame()).toContain("Developer Dashboard")
    expect(setup.captureCharFrame()).toContain("No git history in this folder.")
    expect(setup.captureCharFrame()).toContain("1/7")

    // Right/left walk the sections; the heading and the counter follow.
    setup.mockInput.pressArrow("right")
    await setup.waitForFrame((frame) => frame.includes("AI Contribution") && frame.includes("2/7"))
    setup.mockInput.pressArrow("left")
    await setup.waitForFrame((frame) => frame.includes("Git Activity") && frame.includes("1/7"))

    // Digit shortcuts jump straight to a section.
    setup.mockInput.pressKey("5")
    await setup.waitForFrame((frame) => frame.includes("Shader Pipeline") && frame.includes("5/7"))

    // The shader panel is also honest about a folder without shaders.
    expect(setup.captureCharFrame()).toContain("not scanned in this folder")

    setup.mockInput.pressKey("ESCAPE")
    await setup.waitForFrame((frame) => frame.includes("commands") && !frame.includes("Developer Dashboard"))
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    await task.finally(() => server.stop(true))
  }
})
