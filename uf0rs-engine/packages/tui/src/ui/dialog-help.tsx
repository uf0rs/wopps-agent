import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "./dialog"
import { t } from "../i18n"

export function DialogHelp() {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const shortcuts = Keymap.useShortcuts()

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      { bind: "return", title: t("Close help"), group: "Dialog", run: () => dialog.clear() },
      { bind: "escape", title: t("Close help"), group: "Dialog", run: () => dialog.clear() },
    ],
  }))

  return (
    <DialogLayout
      header={<DialogHeader title={t("Help")} closeLabel="esc/enter" />}
      footer={{ actions: { primary: [{ title: t("ok"), key: "enter", onTrigger: () => dialog.clear() }] } }}
      legacyFooter={
        <box flexDirection="row" justifyContent="flex-end">
          <box
            paddingLeft={3}
            paddingRight={3}
            backgroundColor={theme.background.action.primary.focused}
            onMouseUp={() => dialog.clear()}
          >
            <text fg={theme.text.action.primary.focused}>{t("ok")}</text>
          </box>
        </box>
      }
    >
      <text fg={theme.text.muted}>
        {t("Press")}{" "}{shortcuts.get("command.palette.show")}
        {" "}{t("to see all available actions and commands in any context.")}
      </text>
    </DialogLayout>
  )
}
