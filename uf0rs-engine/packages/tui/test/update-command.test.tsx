import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { directory, json } from "./fixture/tui-client"

// The /update command used to be invisible on older builds; this proves the current one opens
// the update dialog and starts a check against the (fixture) updater.
test("/update opens the update dialog and reports availability", async () => {
  await using state = await tmpdir()
  const location = { directory, project: { id: "project", directory, canonical: directory } }
  const session = {
    id: `ses_${crypto.randomUUID()}`,
    projectID: "project",
    title: "Update fixture",
    agent: "build",
    model: { providerID: "demo", id: "first" },
    location: { directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
  }
  await using setup = await createAppFixture({
    state: state.path,
    config: { animations: false },
    args: { sessionID: session.id },
    fetch: async (url) => {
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
      if (/^\/api\/session\/[^/]+\/(message|inbox|permission)$/.test(url.pathname))
        return json({ data: [], cursor: {} })
      return undefined
    },
  })
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Build · first model Demo"))
  await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)

  setup.mockInput.typeText("/update")
  await setup.waitForFrame((frame) => frame.includes("/update"))
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("An update is available"))
  expect(setup.captureCharFrame()).toContain("Update")
})
