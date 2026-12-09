import { resolveVoiceIntent } from "./intents"

export interface VoiceModes {
  readonly text: boolean
  readonly commands: boolean
}

export type VoiceAction =
  | { readonly type: "insert"; readonly text: string }
  | { readonly type: "send"; readonly text: string }
  | { readonly type: "command"; readonly name: string; readonly input: string }
  | { readonly type: "ignore" }

/**
 * Decides how a recognized phrase reaches the prompt, exactly like typed input:
 *
 * - command mode resolves a leading slash (with its arguments), an exact slash-command name,
 *   or a natural phrase ("открой сессии" -> /sessions) as a command; any other phrase is sent
 *   as a regular message;
 * - text mode keeps the phrase as dictation in the input box for review before Enter;
 * - with both modes on, recognized commands run and everything else stays dictation.
 */
export function routeTranscript(raw: string, modes: VoiceModes, commands: ReadonlySet<string>): VoiceAction {
  const text = raw.trim().replace(/\s+/g, " ")
  if (!text || (!modes.text && !modes.commands)) return { type: "ignore" }
  if (modes.commands) {
    if (text.startsWith("/")) {
      const match = text.slice(1).match(/^(\S+)\s*(.*)$/)
      if (match) return { type: "command", name: match[1]!.toLowerCase(), input: match[2]!.trim() }
    }
    const lowered = text.toLowerCase()
    if (commands.has(lowered)) return { type: "command", name: lowered, input: "" }
    const intent = resolveVoiceIntent(lowered, commands)
    if (intent) return { type: "command", name: intent, input: "" }
    if (!modes.text) return { type: "send", text }
  }
  return { type: "insert", text }
}
