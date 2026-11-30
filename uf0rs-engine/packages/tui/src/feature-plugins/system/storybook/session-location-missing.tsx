import type { Plugin } from "@uf0rs/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { TextAttributes } from "@opentui/core"
import { createSignal } from "solid-js"
import { DialogWorkspaces } from "../../../component/dialog-workspaces"
import { SessionLocationUnavailable } from "../../../routes/session/location-missing"
import type { Story } from "./index"
import { StoryFooter } from "./footer"
import { t } from "../../../i18n"

const directory = "/Users/kit/code/open-source/uf0rs-workerd-profile"

function SessionLocationMissingStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const [message, setMessage] = createSignal(t("Choose another directory to continue"))
  const open = () =>
    props.context.ui.dialog.show(() => (
      <DialogWorkspaces
        projectID="fixture-project"
        initialDirectories={[
          { directory: "/Users/kit/code/open-source/uf0rs" },
          {
            directory: "/Users/kit/code/open-source/uf0rs-instruction-rename",
            strategy: "git_worktree",
          },
        ]}
        fixture
        onSelect={(selection) => {
          if (selection.type !== "directory") return
          setMessage(`${t("Selected")} ${selection.directory}`)
          props.context.ui.dialog.clear()
        }}
      />
    ))

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: t("Back to storybook"),
        group: "Storybook",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
    ],
  }))

  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={theme.background.raised.base}>
      <box paddingLeft={2} paddingRight={2} paddingTop={1} flexGrow={1}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
          Workerd Modal workspace driver
        </text>
        <text fg={theme.text.muted}>build · GPT-5.6 Sol (high)</text>
        <box height={1} />
        <text fg={theme.text.base}>{t("You")}</text>
        <text fg={theme.text.muted}>{t("Test the mounted workspace and verify the deployment.")}</text>
        <box height={1} />
        <text fg={theme.text.base}>Build · GPT-5.6 Sol (high)</text>
        <text fg={theme.text.muted}>{t("The deployment is verified and the worktree is clean.")}</text>
        <box flexGrow={1} />
        <SessionLocationUnavailable directory={directory} onMove={open} />
      </box>
      <StoryFooter
        context={props.context}
        title={t("storybook / missing session directory")}
        status={message()}
        controls={[
          { shortcut: "enter", label: t("confirm") },
          { shortcut: "esc", label: t("back") },
        ]}
      />
    </box>
  )
}

export const sessionLocationMissingStory: Story = {
  id: "session-location-missing",
  title: "Missing session directory",
  render: (context) => <SessionLocationMissingStory context={context} />,
}
