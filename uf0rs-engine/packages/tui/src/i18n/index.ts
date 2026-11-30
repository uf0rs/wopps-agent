import { useInterfaceLanguage } from "../util/interface-language"
import { messages } from "./messages"

export { useInterfaceLanguage } from "../util/interface-language"

/**
 * Translates a user-visible English string into the selected interface language.
 * The English text doubles as the key, so strings that are not wrapped yet simply stay
 * in English and nothing breaks.
 *
 * Call it while rendering: it reads the language signal, so every screen that wraps its
 * text re-renders as soon as `/language` changes the selection.
 */
export function t(text: string): string {
  const language = useInterfaceLanguage()()
  if (language === "en") return text
  return messages[language][text] ?? text
}
