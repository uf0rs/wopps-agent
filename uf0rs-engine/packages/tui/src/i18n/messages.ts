import type { InterfaceLanguage } from "../util/interface-language"
import { commands } from "./messages/commands"
import { dialogs } from "./messages/dialogs"
import { keymap } from "./messages/keymap"
import { routes } from "./messages/routes"
import { session } from "./messages/session"
import { ui } from "./messages/ui"

const areas = [commands, dialogs, keymap, routes, session, ui]

// Every area owns its own dictionary file so translations can be added per screen without
// touching this registry. A missing key falls back to the English source in `t()`.
export const messages: Record<Exclude<InterfaceLanguage, "en">, Record<string, string>> = {
  ru: Object.assign({}, ...areas.map((area) => area.ru)),
  fr: Object.assign({}, ...areas.map((area) => area.fr)),
}
