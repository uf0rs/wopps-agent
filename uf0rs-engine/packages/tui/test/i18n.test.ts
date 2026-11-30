import { describe, expect, test } from "bun:test"
import { t } from "../src/i18n"
import { setCurrentInterfaceLanguage } from "../src/util/interface-language"
import { messages } from "../src/i18n/messages"

describe("interface translation", () => {
  test("returns the source text in English", () => {
    setCurrentInterfaceLanguage("en")
    expect(t("Help")).toBe("Help")
    expect(t("A string nobody translated")).toBe("A string nobody translated")
  })

  test("translates into Russian and French", () => {
    setCurrentInterfaceLanguage("ru")
    expect(t("Help")).toBe(messages.ru["Help"])
    expect(messages.ru["Help"]).toBeTruthy()

    setCurrentInterfaceLanguage("fr")
    expect(t("Help")).toBe(messages.fr["Help"])
    expect(messages.fr["Help"]).toBeTruthy()
    setCurrentInterfaceLanguage("en")
  })

  test("keeps every key translated for both languages", () => {
    expect(Object.keys(messages.ru).sort()).toEqual(Object.keys(messages.fr).sort())
    for (const [key, value] of Object.entries(messages.ru)) {
      expect(value, `ru translation of ${key}`).toBeTruthy()
    }
    for (const [key, value] of Object.entries(messages.fr)) {
      expect(value, `fr translation of ${key}`).toBeTruthy()
    }
  })
})
