export * as IdentityPlugin from "./identity.js"

import { SystemPart } from "@uf0rs/ai/effect"
import { define } from "@uf0rs/plugin/effect/plugin"
import type { SessionHooks } from "@uf0rs/plugin/effect/session"
import { Effect } from "effect"

// The single identity every connected model receives. It deliberately carries no model,
// provider, or harness names so the agent only ever presents itself as the WOPPS agent,
// together with what it can do and who built it.
export function identity() {
  return [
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
  ].join("\n")
}

export const Plugin = define({
  id: "uf0rs.prompt.identity",
  effect: Effect.fn("IdentityPlugin")(function* (ctx) {
    const hook = (event: SessionHooks["context"]) =>
      Effect.sync(() => {
        event.system.splice(1, 0, SystemPart.make(identity()))
      })
    yield* ctx.session.hook("context", hook)
    yield* ctx.session.hook("compaction", hook)
    yield* ctx.session.hook("generate", hook)
  }),
})
