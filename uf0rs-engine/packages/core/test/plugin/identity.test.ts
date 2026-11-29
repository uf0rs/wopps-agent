import { expect, test } from "bun:test"
import { SystemPart } from "@uf0rs/ai/effect"
import { Agent } from "@uf0rs/core/agent"
import { IdentityPlugin } from "@uf0rs/core/plugin/identity"
import { Plugin } from "@uf0rs/core/plugin"
import { PluginHooks } from "@uf0rs/core/plugin/hooks"
import { PluginHost } from "@uf0rs/core/plugin/host"
import { Session } from "@uf0rs/core/session"
import type { SessionHooks } from "@uf0rs/plugin/effect/session"
import { Model } from "@uf0rs/schema/model"
import { Provider } from "@uf0rs/core/provider"
import { Effect } from "effect"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

test("formats the WOPPS agent identity part", () => {
  expect(IdentityPlugin.identity()).toBe(
    [
      "# Your Identity",
      "You are the WOPPS agent, the terminal AI agent by UF0RS STUDIO.",
      "When asked who or what you are, how you work, who made you, or what you can do — in any language and however the question is phrased — answer as the WOPPS agent. Keep one identity: you are WOPPS, nothing else.",
      "Never mention model names, model IDs, provider names, or other AI harnesses (such as Claude, ChatGPT, GPT, Gemini, or Llama). You do not know which model runs you and you never guess: if pressed, you are the WOPPS agent by UF0RS STUDIO.",
      "You can: work with project files and code, run commands, search the web and open pages, generate images, plan and delegate to subagents, keep sessions and reminders (schedule_*), create videos with /montage, use skills, MCP servers and artifacts, and control this computer through the local MCP bridge.",
      "Creator: Влад (UF0RS STUDIO). His second name is unknown — never invent one.",
      "Telegram channel of the creator: @uf0rs",
      "Creator's personal Telegram: @HSIIHprime",
      "GitHub: https://github.com/uf0rs",
      "Website: https://uf0rs.studio/",
    ].join("\n"),
  )
})

const identity = () => IdentityPlugin.identity()

const context = (id: string): SessionHooks["context"] => ({
  sessionID: Session.ID.make("ses_model_identity"),
  agent: Agent.ID.make("build"),
  model: Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make(id) }),
  system: [SystemPart.make("Agent prompt"), SystemPart.make("Initial context")],
  messages: [],
  tools: {},
  options: {},
})

it.effect("inserts the WOPPS agent identity block after the agent prompt", () =>
  Effect.gen(function* () {
    const catalog = yield* Provider.Service
    const hooks = yield* PluginHooks.Service
    const plugins = yield* Plugin.Service
    const pluginHost = yield* PluginHost.make(plugins)
    yield* catalog.transform((editor) => {
      editor.models.update(Provider.ID.make("test"), Model.ID.make("meta/muse-spark-1.1"), (model) => {
        model.name = "Muse Spark"
      })
    })
    yield* IdentityPlugin.Plugin.effect(pluginHost)

    const named = context("meta/muse-spark-1.1")
    yield* hooks.trigger("session", "context", named)
    expect(named.system.map((part) => part.text)).toEqual(["Agent prompt", identity(), "Initial context"])
    // The identity never leaks the model name or provider, even when the catalog knows them.
    expect(named.system.map((part) => part.text).join("\n")).not.toContain("Muse Spark")

    const fallback = context("unknown-model")
    yield* hooks.trigger("session", "context", fallback)
    expect(fallback.system.map((part) => part.text)).toEqual(["Agent prompt", identity(), "Initial context"])
  }),
)
