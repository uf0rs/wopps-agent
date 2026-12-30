import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { summarizeReleaseNotes } from "../src/component/dialog-update"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { directory, json } from "./fixture/tui-client"

type UpdateNotice = { type: "available" | "installed"; version: string }

async function createUpdateFixture(onUpdateNotice?: (notify: (notice: UpdateNotice) => void) => void) {
  const state = await tmpdir()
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
  const setup = await createAppFixture({
    state: state.path,
    config: { animations: false },
    args: { sessionID: session.id },
    onUpdateNotice,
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
  return { setup, state }
}

// The /update command used to be invisible on older builds; this proves the current one opens
// the update dialog and starts a check against the (fixture) updater.
test("/update opens the update dialog and reports availability", async () => {
  const { setup, state } = await createUpdateFixture()
  await using _state = state
  await using _setup = setup
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Build · first model Demo"))
  await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)

  setup.mockInput.typeText("/update")
  await setup.waitForFrame((frame) => frame.includes("/update"))
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("An update is available"))
  expect(setup.captureCharFrame()).toContain("Update")
})

// When the updater reports a new version, everyone gets a dialog — not just a home banner —
// with the version, an offer to update, and a way to decline.
test("a new version opens the update dialog automatically and Skip stops the nagging", async () => {
  let notifyUpdate: ((notice: UpdateNotice) => void) | undefined
  const { setup, state } = await createUpdateFixture((notify) => (notifyUpdate = notify))
  await using _state = state
  await using _setup = setup
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Build · first model Demo"))
  await setup.waitFor(() => setup.renderer.currentFocusedRenderable instanceof TextareaRenderable)
  expect(notifyUpdate).toBeDefined()

  notifyUpdate?.({ type: "available", version: "9.9.9" })
  await setup.waitForFrame((frame) => frame.includes("Update available"))
  expect(setup.captureCharFrame()).toContain("9.9.9")
  expect(setup.captureCharFrame()).toContain("Update")

  // Skip records the version as seen: the same notice must never open the dialog again.
  const lines = setup.captureCharFrame().split("\n")
  const row = lines.findIndex((line) => line.includes("Skip"))
  expect(row).toBeGreaterThanOrEqual(0)
  const line = lines[row]
  if (!line) throw new Error("Skip button is missing")
  await setup.mockMouse.click(line.indexOf("Skip"), row)
  await setup.waitForFrame((frame) => !frame.includes("Update available"))

  notifyUpdate?.({ type: "available", version: "9.9.9" })
  await setup.renderOnce()
  expect(setup.captureCharFrame()).not.toContain("Update available")
})

// "What changed?" in the dialog: markdown stripped, short enough to glance at.
test("release notes are summarized for the update dialog", () => {
  expect(summarizeReleaseNotes(undefined)).toBeUndefined()
  expect(summarizeReleaseNotes("   \n")).toBeUndefined()

  const body = [
    "**WOPPS Agent 0.3.40** - Новый голосовой ввод UF0RS STUDIO.",
    "",
    "### Что нового / What's new",
    "- Кнопка микрофона",
    "- Фикс обновлений",
    "",
    "```bash",
    "npm install",
    "```",
    "",
    "[документация](https://example.com)",
  ].join("\n")
  const summary = summarizeReleaseNotes(body)
  expect(summary).toBeDefined()
  expect(summary).toContain("WOPPS Agent 0.3.40")
  expect(summary).toContain("- Кнопка микрофона")
  expect(summary).not.toContain("###")
  expect(summary).not.toContain("**")
  expect(summary).not.toContain("npm install")
  expect(summary).not.toContain("https://example.com")
  expect(summary).toContain("документация")

  const long = Array.from({ length: 40 }, (_, index) => `- пункт ${index}`).join("\n")
  expect(summarizeReleaseNotes(long)?.endsWith("…")).toBe(true)
})
