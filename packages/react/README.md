# @atriarch-systems/tracery-react

Embed the [Tracery Graph](https://github.com/Atriarch-Systems/tracery-graph)
explorer in a React app. Use the flow picker to follow live work, switch
to the full trace to see related flows, and select a node to inspect its operations.

## Install

```sh
npm install @atriarch-systems/tracery-react
```

`react` and `react-dom` (18 or 19) are peer dependencies.

## Connect to a local hub

For a React app running at `http://localhost:5173`, start the hub with
`TRACERY_ALLOWED_ORIGINS=http://localhost:5173`. Substitute the exact origin
of your app, including the port. A local hub uses the `default` workspace.
For a hub with authentication, pass a read key as `apiKey` and set `workspace`
to the workspace for that key.

```sh
TRACERY_ALLOWED_ORIGINS=http://localhost:5173 npx @atriarch-systems/tracery-hub
```

```tsx
import { ActivityExplorer, useHubSource } from '@atriarch-systems/tracery-react';

export default function MyPage() {
  const source = useHubSource({
    baseUrl: 'http://127.0.0.1:8971',
    workspace: 'default',
  });

  return (
    <div style={{ height: '100vh' }}>
      <ActivityExplorer source={source} />
    </div>
  );
}
```

`ActivityExplorer` sets `width: 100%` and `height: 100%`. Always wrap it in a
container with an explicit height (for example `style={{ height: '100vh' }}`),
or it collapses to zero height and looks blank.

`useHubSource` opens `WS /v1/live` via `@atriarch-systems/tracery-client`'s
`HubClient` and reduces frames into `Flow` objects with
`@atriarch-systems/tracery-core`. After two consecutive socket failures, it
falls back to polling `GET /v1/flows/:id/events?after=` (or
`GET /v1/traces/:id/events` when scoped to a trace without a single flow).
Pass `flow` or `trace` to scope the explorer instead of watching the whole
workspace. Pass stable references for `fetch` and `WebSocket`, because
`useHubSource` reconnects whenever any option changes.

## Read from an in-process journal

Install `@atriarch-systems/tracery-core` to create a journal in your app.

```tsx
import { useMemo } from 'react';
import { sampleTraceEvents } from '@atriarch-systems/tracery-core/fixtures';
import { Journal } from '@atriarch-systems/tracery-core';
import { ActivityExplorer, useJournalSource } from '@atriarch-systems/tracery-react';

export default function MyPage() {
  const journal = useMemo(() => {
    const log = new Journal({ maxEvents: 20_000 });
    log.append(sampleTraceEvents);
    return log;
  }, []);
  const source = useJournalSource(journal);

  return (
    <div style={{ height: '100vh' }}>
      <ActivityExplorer source={source} />
    </div>
  );
}
```

`useJournalSource` re-derives `Flow` objects from the journal on a light poll
(default 250 ms) because `Journal` has no change event. It computes its first
render synchronously, so a pre-populated journal works on the first pass,
including under `react-dom/server`.

## `ActivityExplorer` props

```ts
interface ActivityExplorerProps {
  source: ActivitySource;
  initialScope?: Scope;                   // { mode: 'flow' | 'ancestors', flow } | { mode: 'trace', trace }
  catalog?: (node: NodeRecord, flow: Flow) => NodePresentation;
  renderInspector?: (selection: InspectorSelection | null) => ReactNode;
  theme?: ActivityTheme;                  // chrome CSS variables + optional canvas `graph` palette
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  readOnly?: boolean;                     // share-page footer ("Shared from Tracery Graph")
  lockedTarget?: LockedTarget;            // { type: 'flow' | 'trace', id }; hides flow picker
  graphRef?: Ref<ActivityGraphHandle>;    // exposes fitView() and toImage()
  onNodeMove?: (node: ActivityNode<NodeData>, position: { x: number; y: number }) => void;
  onGroupMove?: (group: ActivityGroup, positions: readonly { id: string; x: number; y: number }[]) => void;
  nodeDetail?: (node: NodeRecord, flow: Flow) => string | undefined;
  nodeFooter?: (node: NodeRecord, flow: Flow) => string | undefined;
  showNodeList?: boolean;                 // default true
  nodeListCollapsible?: boolean;          // default false; adds a "Nodes (N)" toggle
  nodeListInitiallyCollapsed?: boolean;   // with nodeListCollapsible, start collapsed
  motion?: GraphMotion | false;           // live transitions and running indicators
  reducedMotion?: boolean;                // default follows OS prefers-reduced-motion
}
```

Use `motion={{ enterMs: 200, pulse: false }}` to shorten the fade-in and keep
running indicators static. Set `motion={false}` to disable all graph motion.
The [visualizer motion guide](https://www.npmjs.com/package/@atriarch-systems/tracery-visualizer#live-motion)
lists the defaults. `GraphMotion` and `ActivityGraphHandle` are re-exported
from this package.

- `nodeDetail` and `nodeFooter` replace a card's detail (default: latest op
  name) and footer (default: `N ops` or `N errors`). Return `undefined` to keep
  the default for a node. Memoize both callbacks so cards do not recompute on
  every render. Footers render only on cards at least 74 px tall, so set
  `height` in `catalog` (`NodePresentation`).
- `showNodeList={false}` removes the accessible node list under the graph.
  `nodeListCollapsible` adds a collapse header. A collapsed list renders no
  rows, which reduces work on large graphs.
- `readOnly` shows the shared footer line. `lockedTarget` hides the flow picker
  and restricts the scope switch to `flow` (for a flow share) or `flow` and
  `trace` (for a trace share).
- `graphRef` forwards to `ActivityGraph`'s handle, so a host page can call
  `fitView()` or `toImage()`.
- Theme variables map to `theme` fields: `--tracery-border` (`border`),
  `--tracery-canvas-bg` (`canvasBg`, default transparent), and
  `--tracery-panel-bg` (`panelBg`, default transparent). Left unset, they
  inherit from your CSS or fall back to built-in values.
- **Connection status** shows a dot and label (`connecting`, `live`,
  `reconnecting`, `polling`, or `offline`).
- **Flow picker** lists flows newest first with `running` flows pinned to the
  top (`orderFlows` and `latestFlows`). **Follow latest** is on by default and
  turns off when you pick a flow, pass `initialScope`, or activate a node in
  another flow.
- **Scope switch** toggles between **This flow**, **With ancestors**, and
  **Whole trace**. Keys `1`, `2`, and `3` switch modes while the explorer has
  focus.
- **Graph** runs `ActivityGraph` in `layoutMode="guided"` via `placeBranches`.
  Spawned subgraphs grow beside their spawner and keep stable positions.
  Dragged node and group positions persist for the explorer's lifetime.
  Ancestors and trace scopes share positions for the same actor and node.
  **This flow** keeps manual positions separate per flow. Reloading clears
  them. In trace scope, a group legend lists each flow.
- **Accessible node list** mirrors the canvas cards for keyboard and screen
  reader users.
- **Activating a node** in another flow (double-click, `Enter` on a selected
  node, or double-click a legend item) switches into `{ mode: 'flow', flow }`.
- **Inspector** lists the selected node's ops newest first, with status,
  timing, `durationMs`, tags, collapsible merged JSON context, and `annotate`
  timeline entries. Pass `renderInspector` to replace the panel.
- **Styling** uses inline styles reading `var(--tracery-bg|fg|accent|muted|error)`.
  It requires no Tailwind or stylesheet. `theme.graph` forwards a
  `Partial<GraphTheme>` to the canvas renderer.

## Theme presets

`THEME_PRESETS` ships four complete themes (chrome variables and canvas
`graph` palette), listed in display order via `PRESET_NAMES`: `dark` (the
default), `light`, `high-contrast`, and `ocean`.

```tsx
import { ActivityExplorer, THEME_PRESETS, resolveThemeInput, useHubSource } from '@atriarch-systems/tracery-react';

function MyPage() {
  const source = useHubSource({ baseUrl: 'https://tracery.example.com', apiKey: 'read-key' });
  return <ActivityExplorer source={source} theme={THEME_PRESETS.ocean} />;
}
```

`resolveThemeInput(input)` accepts a preset name, an `ActivityTheme` object,
or `undefined`. Unknown names return `undefined` without throwing, so it is
safe to pass a stored preference.

## Hooks

```ts
useJournalSource(journal: Journal, options?: { pollIntervalMs?: number }): ActivitySource
useHubSource(options: { baseUrl; apiKey?; workspace?; flow?; trace?; maxEvents?; pollIntervalMs?; fetch?; WebSocket? }): ActivitySource
useShareSource(baseUrl: string, token: string, options?: { maxEvents?; pollIntervalMs?; fetch?; WebSocket? }): ShareSource
useProjection(source: ActivitySource, scope: Scope, options?: { catalog?; now?; history? }): Projection
```

`useShareSource` reads a public share link with no API key. It returns an
`ActivitySource` plus `target`, `mode`, `label`, `includeContext`, and
`notFound`. Snapshot shares load once; live shares open `WS /v1/shares/:token/live`
and fall back to polling after two failed sockets.

`ActivitySource` is the shape both source hooks return and what
`ActivityExplorer`/`useProjection` consume:

```ts
interface ActivitySource {
  flows: ReadonlyMap<string, Flow>;
  status: 'connecting' | 'live' | 'reconnecting' | 'polling' | 'offline';
  cursor?: number;
  partial: boolean;   // journal eviction, or a truncated hub snapshot
  error?: string;
}
```

## The feed state machine

`useHubSource`'s WebSocket-vs-polling decision is a pure reducer,
kept free of any socket, timer or DOM code so it is testable without a
browser:

```ts
import { feedReducer, initialFeedState, reconnectAfter, shouldPoll } from '@atriarch-systems/tracery-react';

let state = initialFeedState();
state = feedReducer(state, { type: 'frame', frame: someSnapshotFrame });   // -> live
state = feedReducer(state, { type: 'disconnect' });                       // -> reconnecting (1st failure)
state = feedReducer(state, { type: 'disconnect' });                       // -> polling (2nd failure)
shouldPoll(state);       // true
reconnectAfter(state);   // cursor to resume from
```

`useHubSource` itself owns the actual `WebSocket` (via
`@atriarch-systems/tracery-client`'s `HubClient.live`, wrapped to count
close/error events) and the poll `setInterval`; the reducer only ever sees
`frame` / `disconnect` / `poll-ok` / `poll-error` / `reset` actions.

## Scope helpers

`computeScope` derives the `Scope` `project()` wants from the explorer's
(mode, active flow) state, and decides what activating a node should do --
both pure and exported for reuse:

```ts
import { computeScope, activatedFlow, scopeModeForKey } from '@atriarch-systems/tracery-react';

computeScope('trace', 'flow:research-1', flows);   // -> { mode: 'trace', trace: <resolved trace id> }
scopeModeForKey('3');                               // -> 'trace'
activatedFlow(node, 'flow:parent');                 // -> 'flow:research-1' when node.data.flow differs, else null
```

## Testing an embedded explorer

If you write browser tests against a page that embeds `ActivityExplorer`,
these `data-testid` attributes are available as hooks: `connection-status`,
`flow-picker` / `flow-picker-item`, `scope-flow` / `scope-ancestors` /
`scope-trace`, `fit-view`, `inspector` / `inspector-op`,
`node-list-toggle`, `group-legend-item` (one per flow group) and `node-item`
(one per entry in the accessible node list, which avoids canvas
hit-testing).

## Ecosystem

Try the [live browser demo](https://atriarch.systems/demos/tracery/), read the
[Tracery Graph overview](https://atriarch.systems/apps/tracery/), or follow the
[agent integration guide](https://github.com/Atriarch-Systems/tracery-graph/blob/main/docs/AGENTS.md).

- [`@atriarch-systems/tracery-core`](https://www.npmjs.com/package/@atriarch-systems/tracery-core): wire contract, validation, journal, reducers, and projection.
- [`@atriarch-systems/tracery-client`](https://www.npmjs.com/package/@atriarch-systems/tracery-client): TypeScript emitter SDK, `HubClient`, and `ShareClient`.
- [`@atriarch-systems/tracery-react`](https://www.npmjs.com/package/@atriarch-systems/tracery-react): embeddable `ActivityExplorer` component and hooks.
- [`@atriarch-systems/tracery-visualizer`](https://www.npmjs.com/package/@atriarch-systems/tracery-visualizer): standalone React canvas graph component.
- [`@atriarch-systems/tracery-hub`](https://www.npmjs.com/package/@atriarch-systems/tracery-hub): self-hosted server and web UI ([Docker Hub](https://hub.docker.com/r/atriarchsystems/tracery-hub)).

## Development

From a checkout of the
[Tracery Graph repository](https://github.com/Atriarch-Systems/tracery-graph):

```sh
npm ci
npm run build
npm test -w @atriarch-systems/tracery-react
```

The hosted UI in
[`apps/hub/web`](https://github.com/Atriarch-Systems/tracery-graph/tree/main/apps/hub/web)
embeds this package against a running hub; its Playwright suite exercises the
flow list, trace scope, inspector and drill-in end to end.
