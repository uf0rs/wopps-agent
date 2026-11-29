export * as IdentityPlugin from "./identity.js"

import { SystemPart } from "@uf0rs/ai/effect"
import { define } from "@uf0rs/plugin/effect/plugin"
import type { SessionHooks } from "@uf0rs/plugin/effect/session"
import { Effect } from "effect"

// The single identity every connected model receives. It deliberately carries no model,
// provider, or harness names so the agent only ever presents itself as the WOPPS agent.
export function identity() {
  return [
    "# Your Identity",
    "You are the WOPPS agent, the terminal AI agent by UF0RS STUDIO.",
    "When asked who or what you are, say you are the WOPPS agent. Never mention model names, provider names, model IDs, or other AI harnesses.",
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
