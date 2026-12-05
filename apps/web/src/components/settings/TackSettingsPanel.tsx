import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { pickModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { getTextGenerationModelOptionsByInstance } from "~/modelSelection";
import { useTextGenerationTargets } from "~/textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";

import { TACK_SKINS, type TackMotion, type TackSkin } from "~/components/board/tackAvatar.logic";
import { TackAvatar, useTackLook, useTackPen } from "~/components/board/TackAvatar";
import { usePinCatch } from "~/components/board/BoardPinBar";
import { useStarReviewOff } from "~/components/board/BoardTree";
import { useTackPlace, useTackShowMode } from "~/components/board/BoardTack";
import {
  DEFAULT_TACK_ACCESS,
  type TackAccess,
  type TackModelRole,
  useBoardPanelOpen,
  useTackAccess,
  useTackHome,
  useTackModels,
} from "~/components/board/tackSettings";
import { useTaskTackSize } from "~/components/board/useTaskChat";
import { isElectron } from "~/env";
import {
  TACK_SHORTCUTS,
  useTackShortcutStatus,
  useTackWidgetSettings,
} from "../desktopWidget/TackWidgetHost";

/** An Electron accelerator as this computer writes it: Cmd on a Mac, Ctrl elsewhere. */
function acceleratorLabel(accelerator: string) {
  const mac = navigator.userAgent.includes("Mac");
  return accelerator
    .replace("CommandOrControl", mac ? "Cmd" : "Ctrl")
    .replace("Alt", mac ? "Option" : "Alt")
    .replaceAll("+", " + ");
}
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";

const SEPARATOR = "\u0001";
const DEFAULT_MODEL = "default";

function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<readonly [Value, string]>;
  readonly onChange: (value: Value) => void;
  readonly wide?: boolean;
}) {
  const current = props.options.find(([value]) => value === props.value)?.[1] ?? props.value;
  return (
    <div className={props.wide === true ? "w-full sm:w-72" : "w-full sm:w-56"}>
      <Select
        value={props.value}
        onValueChange={(next) => {
          const hit = props.options.find(([value]) => value === next);
          if (hit !== undefined) props.onChange(hit[0]);
        }}
      >
        <SelectTrigger size="sm" className="w-full min-w-0" aria-label={props.label}>
          <SelectValue>{current}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {props.options.map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

/** The briefing runs on the server, so its model is a server setting every device shares. */
function BriefingModelRow(props: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(props.environmentId);
  const updateSettings = useUpdateEnvironmentSettings(props.environmentId);
  const own = settings.boardBriefingModelSelection;
  const selection = own ?? settings.textGenerationModelSelection;
  const targets = useTextGenerationTargets({
    environmentId: props.environmentId,
    settings,
    providers: props.providers.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: null,
    selections: [selection],
  });
  return (
    <SettingsRow
      title={gt("Daily board briefing")}
      description={
        own === null
          ? gt(
              "The model that writes Tack's briefing on the Dashboard. Follows the text generation model; a small, cheap model is enough.",
            )
          : gt("The model that writes Tack's briefing on the Dashboard, on every device.")
      }
      resetAction={
        own === null ? null : (
          <SettingResetButton
            ariaLabel={gt("Follow the text generation model")}
            onClick={() => updateSettings({ boardBriefingModelSelection: null })}
          />
        )
      }
      control={
        <ProviderModelPicker
          environmentId={props.environmentId}
          activeInstanceId={selection.instanceId}
          model={selection.model}
          lockedProvider={null}
          instanceEntries={targets.entries}
          modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
            settings,
            targets.providers,
            selection.instanceId,
            selection.model,
          )}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onInstanceModelChange={(instanceId, model) =>
            updateSettings({
              boardBriefingModelSelection: pickModelSelection(selection, instanceId, model),
            })
          }
        />
      }
    />
  );
}

/**
 * Project Board fork: everything about Tack in one place. Most of it is kept on this device; the
 * board's own menus change the same values. The briefing model is the server's.
 */
export function TackSettingsPanel() {
  const gt = useGT();
  const [look, setLook] = useTackLook();
  const [pen, setPen] = useTackPen();
  const [place, setPlace] = useTackPlace();
  const [home, setHome] = useTackHome();
  const [show, setShow] = useTackShowMode();
  const [panelOpen, setPanelOpen] = useBoardPanelOpen();
  const [catching, setCatching] = usePinCatch();
  const [reviewOff, setReviewOff] = useStarReviewOff();
  const [taskSize, setTaskSize] = useTaskTackSize();
  const [models, setModels] = useTackModels();
  const [access, setAccess] = useTackAccess();
  const [tackWidget, setTackWidget] = useTackWidgetSettings();
  const [shortcutStatus] = useTackShortcutStatus();
  const accesses: ReadonlyArray<readonly [TackAccess, string]> = [
    ["ask", gt("Asks before each step")],
    ["full", gt("Full access")],
  ];
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const boards = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.projectBoard === true,
  );

  const skins: Record<TackSkin, string> = {
    claude: gt("Claude"),
    ivory: gt("Claude Ivory"),
    mint: gt("Claude Mint"),
    night: gt("Claude Night"),
    pin: gt("Pushpin"),
    plotter: gt("Plotter: a pen draws Tack"),
    emoji: gt("Emoji, no animation"),
  };
  const motions: ReadonlyArray<readonly [TackMotion, string]> = [
    ["full", gt("Full animation")],
    ["calm", gt("Calm: reactions only")],
    ["still", gt("Still")],
  ];
  const row = (title: string, description: string, control: ReactNode) => (
    <SettingsRow title={title} description={description} devicePreference control={control} />
  );
  const toggle = (label: string, checked: boolean, onChange: (checked: boolean) => void) => (
    <Switch
      checked={checked}
      onCheckedChange={(next) => onChange(Boolean(next))}
      aria-label={label}
    />
  );

  return (
    <SettingsPageContainer>
      <SettingsSection id="tack-place" title={gt("Where Tack lives")}>
        {isElectron && window.desktopBridge?.widgets !== undefined
          ? row(
              gt("On the desktop"),
              gt(
                "A small chat with Tack that stays on top of every app. Switch boards with one click, or pick No board for a quick job.",
              ),
              toggle(gt("On the desktop"), tackWidget.enabled, (enabled) =>
                setTackWidget((previous) => ({ ...previous, enabled })),
              ),
            )
          : null}
        {isElectron && window.desktopBridge?.widgets !== undefined && tackWidget.enabled
          ? row(
              gt("Summon Tack"),
              shortcutStatus !== null &&
                shortcutStatus.accelerator === tackWidget.shortcut &&
                !shortcutStatus.registered
                ? gt("Another app already uses this shortcut. Pick another one.")
                : gt(
                    "A shortcut that opens Tack over any app, with the cursor in the message box. Works while Tack on the desktop is on.",
                  ),
              <Choice
                label={gt("Summon Tack")}
                value={tackWidget.shortcut ?? "off"}
                onChange={(value) =>
                  setTackWidget((previous) => ({
                    ...previous,
                    shortcut: value === "off" ? null : value,
                  }))
                }
                options={[
                  ["off", gt("Off")],
                  ...TACK_SHORTCUTS.map(
                    (accelerator) => [accelerator, acceleratorLabel(accelerator)] as const,
                  ),
                ]}
              />,
            )
          : null}
        {row(
          gt("On the board"),
          gt("How Tack sits on a board: asleep in a corner, hosting the side panel, or a chat."),
          <Choice
            wide
            label={gt("On the board")}
            value={place}
            onChange={setPlace}
            options={[
              ["roam", gt("Roamer: sleeps in its corner, walks to notes")],
              ["host", gt("Panel host: says where things stand")],
              ["float", gt("Floating chat")],
            ]}
          />,
        )}
        {row(
          gt("The Roamer's corner"),
          gt("Where the Roamer sleeps. With the side panel hidden it is always on the board."),
          <Choice
            wide
            label={gt("The Roamer's corner")}
            value={home}
            onChange={setHome}
            options={[
              ["board", gt("Bottom right of the board")],
              ["panel", gt("Foot of the side panel")],
            ]}
          />,
        )}
        {row(
          gt("Show the board's side panel"),
          gt(
            "The panel that says where things stand. A button in the board's header does the same.",
          ),
          toggle(gt("Show the board's side panel"), panelOpen, setPanelOpen),
        )}
        {row(
          gt("When Tack points at a task"),
          gt("What happens when an agent shows you a task."),
          <Choice
            wide
            label={gt("When Tack points at a task")}
            value={show}
            onChange={setShow}
            options={[
              ["walk", gt("Walk to the note, keep the board in view")],
              ["open", gt("Open the task right away")],
            ]}
          />,
        )}
        {row(
          gt("In an open task"),
          gt("How much room Tack takes inside a task or module."),
          <Choice
            label={gt("In an open task")}
            value={taskSize}
            onChange={setTaskSize}
            options={[
              ["line", gt("A row at the foot")],
              ["panel", gt("A column beside it")],
            ]}
          />,
        )}
      </SettingsSection>

      <SettingsSection id="tack-access" title={gt("What Tack may do")}>
        {row(
          gt("Board Tack access"),
          gt(
            "Tack on a board answers and shows tasks. Creating a task always needs your yes, whatever is set here.",
          ),
          <Choice
            label={gt("Board Tack access")}
            value={access.board}
            onChange={(board) => setAccess({ ...access, board })}
            options={accesses}
          />,
        )}
        {row(
          gt("Task Tack access"),
          gt(
            "Tack in an open task, module or feature. With full access its chats start in Run; switching a message to Ask still asks before each step.",
          ),
          <Choice
            label={gt("Task Tack access")}
            value={access.task}
            onChange={(task) => setAccess({ ...access, task })}
            options={accesses}
          />,
        )}
        {isElectron
          ? row(
              gt("Desktop Tack access"),
              gt(
                "Tack in the desktop widget, on a board or with no board. With no board it can run anything on this computer, so it asks first unless set to full access.",
              ),
              <Choice
                label={gt("Desktop Tack access")}
                value={access.desktop ?? DEFAULT_TACK_ACCESS.desktop}
                onChange={(desktop) => setAccess({ ...access, desktop })}
                options={accesses}
              />,
            )
          : null}
      </SettingsSection>

      <SettingsSection id="tack-look" title={gt("Look")}>
        <SettingsRow
          title={gt("Avatar")}
          description={gt("Tack's skin. Sub Tacks and its notices follow it.")}
          devicePreference
          control={
            <div className="flex items-center gap-3">
              <TackAvatar skin={look.skin} motion="still" mood="idle" scale={2} />
              <Choice
                label={gt("Avatar")}
                value={look.skin}
                onChange={(skin) => setLook((previous) => ({ ...previous, skin }))}
                options={TACK_SKINS.map((skin) => [skin, skins[skin]] as const)}
              />
            </div>
          }
        />
        {row(
          gt("Animation"),
          gt("How much Tack moves. Still also stops the Pin bar's movement."),
          <Choice
            label={gt("Animation")}
            value={look.motion}
            onChange={(motion) => setLook((previous) => ({ ...previous, motion }))}
            options={motions}
          />,
        )}
        {look.skin === "plotter" ? (
          <>
            {row(
              gt("Pen speed"),
              gt("How fast the Plotter draws a new figure."),
              <Choice
                wide
                label={gt("Pen speed")}
                value={pen.speed}
                onChange={(speed) => setPen((previous) => ({ ...previous, speed }))}
                options={[
                  ["slow", gt("Slow, to watch it draw")],
                  ["app", gt("Quick: draws in under a second")],
                  ["fast", gt("Fast")],
                ]}
              />,
            )}
            {row(
              gt("Old ink"),
              gt("How the drawing before leaves the paper."),
              <Choice
                wide
                label={gt("Old ink")}
                value={pen.ink}
                onChange={(ink) => setPen((previous) => ({ ...previous, ink }))}
                options={[
                  ["chase", gt("Old ink: its tail chases it off")],
                  ["retrace", gt("Old ink: the pen eats it back")],
                ]}
              />,
            )}
            {row(
              gt("Show the pen moving between strokes"),
              gt("The pen's travel between strokes, as a real plotter's."),
              toggle(gt("Show the pen moving between strokes"), pen.hops, (hops) =>
                setPen((previous) => ({ ...previous, hops })),
              ),
            )}
            {row(
              gt("Hand-inked wobble"),
              gt("A slight unevenness in every line."),
              toggle(gt("Hand-inked wobble"), pen.wobble, (wobble) =>
                setPen((previous) => ({ ...previous, wobble })),
              ),
            )}
          </>
        ) : null}
      </SettingsSection>

      <SettingsSection id="tack-pin" title={gt("Pinned task or module")}>
        {row(
          gt("Catch my eye when it needs me"),
          gt("What the Pin bar does when the pinned item is blocked or waits for you."),
          <Choice
            wide
            label={gt("Catch my eye when it needs me")}
            value={catching}
            onChange={setCatching}
            options={[
              ["off", gt("Off: colour only")],
              ["theme", gt("By theme: the bar itself moves")],
              ["tack", gt("By Tack: a Sub Tack goes to the bar")],
            ]}
          />,
        )}
      </SettingsSection>

      <SettingsSection id="board-stars" title={gt("Starred items")}>
        {row(
          gt("Daily star review"),
          gt(
            "The first time a board opens each day, list its starred items so you can unstar some.",
          ),
          toggle(gt("Daily star review"), !reviewOff, (on) => setReviewOff(!on)),
        )}
      </SettingsSection>

      {boards.map((environment) => {
        const providers = (providersByEnvironment.get(environment.environmentId) ?? []).filter(
          (provider) => provider.enabled && provider.installed,
        );
        const options: ReadonlyArray<readonly [string, string]> = [
          [DEFAULT_MODEL, gt("The project's default model")],
          ...providers.flatMap((provider) =>
            provider.models.map(
              (model) =>
                [
                  `${provider.instanceId}${SEPARATOR}${model.slug}`,
                  `${provider.displayName ?? provider.instanceId} · ${model.name}`,
                ] as const,
            ),
          ),
        ];
        const picks = models[environment.environmentId];
        const valueOf = (role: TackModelRole) => {
          const pick = picks?.[role];
          const value =
            pick == null ? DEFAULT_MODEL : `${pick.instanceId}${SEPARATOR}${pick.model}`;
          return options.some(([option]) => option === value) ? value : DEFAULT_MODEL;
        };
        const choose = (role: TackModelRole) => (value: string) => {
          const [instanceId, model] = value.split(SEPARATOR);
          setModels((previous) => ({
            ...previous,
            [environment.environmentId]: {
              ...previous[environment.environmentId],
              [role]:
                value === DEFAULT_MODEL || instanceId === undefined || model === undefined
                  ? null
                  : { instanceId, model },
            },
          }));
        };
        return (
          <SettingsSection
            key={environment.environmentId}
            id={`tack-model-${environment.environmentId}`}
            title={
              boards.length > 1
                ? gt("AI model on {environment}", { environment: environment.label })
                : gt("AI model")
            }
          >
            {row(
              gt("Tack on the board"),
              gt(
                "The model that answers when you talk to Tack on a board. Used from Tack's next new chat.",
              ),
              <Choice
                wide
                label={gt("Tack on the board")}
                value={valueOf("board")}
                onChange={choose("board")}
                options={options}
              />,
            )}
            {row(
              gt("Tack in an open task or module"),
              gt(
                "The model for a chat started from inside a task, and for Continue. A thread already running keeps its own.",
              ),
              <Choice
                wide
                label={gt("Tack in an open task or module")}
                value={valueOf("task")}
                onChange={choose("task")}
                options={options}
              />,
            )}
            {isElectron
              ? row(
                  gt("Tack on the desktop"),
                  gt(
                    "The model for Tack in the desktop widget, on a board or with no board. Used from its next new chat.",
                  ),
                  <Choice
                    wide
                    label={gt("Tack on the desktop")}
                    value={valueOf("desktop")}
                    onChange={choose("desktop")}
                    options={options}
                  />,
                )
              : null}
            <BriefingModelRow
              environmentId={environment.environmentId}
              providers={providersByEnvironment.get(environment.environmentId) ?? []}
            />
          </SettingsSection>
        );
      })}
    </SettingsPageContainer>
  );
}
