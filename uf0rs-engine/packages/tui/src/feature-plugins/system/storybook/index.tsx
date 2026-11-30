import { Plugin } from "@uf0rs/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, For, type JSX } from "solid-js"
import { StoryFooter } from "./footer"
import { t } from "../../../i18n"
import { mermanLayoutsStory } from "./merman-layouts"
import { sessionTabsStory } from "./session-tabs"
import { sessionLocationMissingStory } from "./session-location-missing"
import { oneCellSpinnerStory } from "./one-cell-spinner"
import { linkClicksStory } from "./link-clicks"
import { highlightsStory } from "./highlights"
import { todoStory } from "./todo"

/**
 * A story is a full-screen, fixture-driven simulation of a real production component. Stories own
 * their entire screen (including any footer) and should bind escape back to the storybook index.
 */
export type Story = {
  id: string
  title: string
  render: (context: Plugin.Context) => JSX.Element
}

const stories: Story[] = [
  mermanLayoutsStory,
  sessionTabsStory,
  sessionLocationMissingStory,
  oneCellSpinnerStory,
  linkClicksStory,
  highlightsStory,
  todoStory,
]

function Commands(props: { context: Plugin.Context }) {
  props.context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "app.storybook",
        title: t("Open storybook"),
        group: "Debug",
        palette: true,
        run() {
          props.context.ui.router.navigate({ type: "plugin", name: "storybook" })
          props.context.ui.dialog.clear()
        },
      },
      ...stories.map((story) => ({
        id: `app.storybook.${story.id}`,
        title: `Storybook: ${t(story.title)}`,
        group: "Debug",
        palette: true as const,
        run() {
          props.context.ui.router.navigate({ type: "plugin", name: "storybook", data: { story: story.id } })
          props.context.ui.dialog.clear()
        },
      })),
    ],
  }))
  return null
}

function StorybookIndex(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const [selected, setSelected] = createSignal(0)
  const open = (story: Story) =>
    props.context.ui.router.navigate({ type: "plugin", name: "storybook", data: { story: story.id } })

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: t("Back home"),
        group: "Storybook",
        run() {
          props.context.ui.router.navigate({ type: "home" })
        },
      },
      {
        bind: "up,k",
        title: t("Previous story"),
        group: "Storybook",
        run: () => setSelected((current) => (current + stories.length - 1) % stories.length),
      },
      {
        bind: "down,j",
        title: t("Next story"),
        group: "Storybook",
        run: () => setSelected((current) => (current + 1) % stories.length),
      },
      {
        bind: "return",
        title: t("Open story"),
        group: "Storybook",
        run: () => open(stories[selected()]),
      },
      ...stories.map((story, index) => ({
        bind: String(index + 1),
        title: `${t("Open")} ${t(story.title)}`,
        group: "Storybook",
        run: () => open(story),
      })),
    ],
  }))

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background.base}
    >
      <box paddingTop={2} paddingLeft={2} flexDirection="column">
        <text fg={theme.text.base}>{t("storybook")}</text>
        <text fg={theme.text.muted}>{t("fixture-driven simulations of production components")}</text>
        <box height={1} />
        <For each={stories}>
          {(story, index) => (
            <text fg={index() === selected() ? theme.text.base : theme.text.muted}>
              {index() === selected() ? "› " : "  "}
              {index() + 1} {t(story.title)}
            </text>
          )}
        </For>
      </box>
      <box flexGrow={1} />
      <StoryFooter
        context={props.context}
        title={t("storybook")}
        controls={[
          { shortcut: "↑/↓", label: t("select") },
          { shortcut: "enter", label: t("open") },
          { shortcut: "esc", label: t("home") },
        ]}
      />
    </box>
  )
}

export default Plugin.define({
  id: "uf0rs.storybook",
  setup(context) {
    context.ui.router.register({
      name: "storybook",
      render: (input) => {
        const story = stories.find((story) => story.id === input.data?.story)
        if (story) return story.render(context)
        return <StorybookIndex context={context} />
      },
    })
    context.ui.slot({ append: "app", render: () => <Commands context={context} /> })
  },
})
