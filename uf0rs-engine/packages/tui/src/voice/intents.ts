/**
 * Natural speech in front of a command: verbs users say before an action ("открой сессии",
 * "open help") and spoken synonyms per command name. Every phrase is matched case-insensitively
 * against any language — the recognizer's language and the interface language are independent.
 */

/** Leading words stripped before matching the rest of the phrase against commands. */
export const voiceIntentVerbs: readonly string[] = [
  // ru
  "открой",
  "откройте",
  "открыть",
  "покажи",
  "покажите",
  "показать",
  "запусти",
  "запустите",
  "запустить",
  "вызови",
  "вызовите",
  "вызвать",
  "перейди",
  "перейдите",
  "перейти",
  "зайди",
  "сделай",
  "сделайте",
  "сделать",
  "нужно",
  "мне",
  "пожалуйста",
  "please",
  // en
  "open",
  "show",
  "run",
  "start",
  "launch",
  "go to",
  "give me",
  "let me",
  "make",
  // fr
  "ouvre",
  "ouvre-moi",
  "affiche",
  "lance",
  "va sur",
  "montre",
  "fais",
]

/** Spoken synonyms per slash-command name; matched only when the command exists. */
export const voiceIntentAliases: Readonly<Record<string, readonly string[]>> = {
  sessions: [
    "сессии",
    "список сессий",
    "мои сессии",
    "переключить сессию",
    "сменить сессию",
    "sessions",
    "session list",
    "list sessions",
    "switch session",
    "les sessions",
    "liste des sessions",
  ],
  new: [
    "новая сессия",
    "новый чат",
    "новый диалог",
    "создай сессию",
    "создать сессию",
    "new session",
    "new chat",
    "create session",
    "nouvelle session",
    "nouvelle conversation",
  ],
  clear: [
    "очисти",
    "очисти сессию",
    "очистить",
    "сбрось",
    "новый контекст",
    "clear",
    "clear session",
    "reset",
    "effacer",
    "efface la session",
  ],
  help: ["помощь", "справка", "помоги", "help", "aide", "aide-moi"],
  models: ["модели", "модель", "сменить модель", "выбрать модель", "models", "model", "switch model", "modèles", "choisir le modèle"],
  reload: ["перезагрузи", "перезагрузить", "обнови конфигурацию", "перечитай конфиг", "reload", "refresh", "recharger"],
  voice: ["голос", "голосовое меню", "голосовой ввод", "микрофон", "voice", "menu vocal", "voix"],
  themes: ["темы", "тема", "сменить тему", "themes", "theme", "thèmes", "changer le thème"],
  compact: ["сожми", "сжать", "компакт", "уплотни", "compact", "compress", "compresser"],
  montage: ["монтаж", "видео", "сделай видео", "montage", "video", "vidéo"],
  dashboard: ["панель", "дашборд", "статистика", "dashboard", "stats"],
}

/**
 * The verbs + a phrase ("открой сессии") resolve to the command name when the remainder is a
 * known command name or alias. Whisper sometimes clips the tail of a short phrase ("открой
 * сесси"), so a single word also matches as a prefix of a known alias or command name.
 * Returns the command name or undefined.
 */
export function resolveVoiceIntent(phrase: string, commands: ReadonlySet<string>): string | undefined {
  let rest = phrase
  // Strip up to two leading verbs/fillers: "открой мне сессии" -> "сессии".
  for (let attempt = 0; attempt < 2; attempt++) {
    const match = voiceIntentVerbs.find((verb) => rest === verb || rest.startsWith(`${verb} `))
    if (!match) break
    rest = rest.slice(match.length).trim()
  }
  if (!rest) return undefined
  if (commands.has(rest)) return rest
  const singleWord = !rest.includes(" ")
  if (singleWord && rest.length >= 4) {
    for (const name of commands) {
      if (name.startsWith(rest)) return name
    }
  }
  for (const [name, aliases] of Object.entries(voiceIntentAliases)) {
    if (!commands.has(name)) continue
    if (aliases.includes(rest)) return name
    if (singleWord && rest.length >= 4 && aliases.some((alias) => alias.startsWith(rest))) return name
  }
  return undefined
}
