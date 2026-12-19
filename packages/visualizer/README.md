# @atriarch-systems/tracery-visualizer

Draw interactive activity graphs in React. Pass in nodes and directed edges,
then update their status and counts as work progresses. The component handles
layout, animation, selection, dragging and zooming in a canvas.

You can use it with any data source. For a flow picker, live hub updates and
an operation inspector, see [Tracery React](https://www.npmjs.com/package/@atriarch-systems/tracery-react).

## Install

```sh
npm install @atriarch-systems/tracery-visualizer
```

`react` and `react-dom` (18 or 19) are peer dependencies.

## Draw a two-node graph

Use this component in a React 18 or 19 app with TypeScript. The canvas fills
its container, so give the container a height. Click a card to inspect its data.

```tsx
import { ActivityGraph, type ActivityNode, type ActivityEdge,
  type NodePresentation } from '@atriarch-systems/tracery-visualizer';

// Your application defines how each kind of node looks.
const catalog = {
  input: { badge: 'SOURCE', icon: '↔' },
  worker: { badge: 'WORKER', icon: '✳', width: 152, height: 74, accent: '#adf17b' },
} satisfies Record<string, NodePresentation>;

const nodes: ActivityNode<{ operationId: string }>[] = [
  { id: 'source', label: 'Inbox', presentation: catalog.input,
    position: { x: -200, y: 0, anchored: true } },
  { id: 'worker', label: 'Research', detail: 'Reading sources',
    presentation: catalog.worker, status: 'running',
    activity: { highlighted: true }, data: { operationId: 'call-123' } },
];
const edges: ActivityEdge[] = [
  { id: 'source-worker', source: 'source', target: 'worker',
    label: 'invoke', count: 3, activity: { highlighted: true } },
];

export default function ExampleGraph() {
  return (
    <div style={{ height: 600 }}>
      <ActivityGraph nodes={nodes} edges={edges}
        onNodeSelect={node => console.log(node?.data)} />
    </div>
  );
}
```

## Update a graph

Keep node and edge IDs stable across renders. Pass new arrays when labels,
counts or activity change. Attach application data to a node's `data` field
to retrieve it in `onNodeSelect`. The component keeps layout coordinates
separate from the objects you provide.

- Keep node and edge IDs stable across renders. Pass new arrays when labels,
  counts, or activity change. Attach application data to a node's `data` field
  to retrieve it in `onNodeSelect`. Layout coordinates stay separate from the
  objects you pass.
- Exports include `ActivityNode<Data>`, `ActivityEdge<Data>`, `ActivityGroup`,
  `NodePresentation`, `Activity`, `ActivityGraphProps`, and
  `ActivityGraphHandle`. Import `./types` for a renderer-free type entry point.
  `VISUALIZER_CONTRACT_VERSION` is `3` (it versions this presentation
  contract, not any WebSocket protocol).
- All timestamps are epoch milliseconds: `highlighted` lights an item,
  `completedAt` fades the highlight to gray, and `removedAt` fades the item
  out. Remove expired items from your arrays in application code. `updatedAt`
  animates a call traveling along an edge.
- Distinct edge IDs keep incoming, outgoing, and multi-relationship counts
  separate. Callers configure edge curvature, labels, and accents. An edge
  label pill renders when `count` is above 1, when `showLabel` is set, or when
  either end is selected. It reads `invoke` for count 1 and `invoke x3` for
  count 3; unnamed single edges have no pill.
- Running nodes pulse with a breathing border and indicator. `active` defaults
  to `status === 'running'`. Set it explicitly to keep an error state visible
  while another operation on the same node is still running. Completed or
  unhighlighted nodes never pulse. Reduced motion draws a static active border.
- Give the host container a nonzero height. Pass `apiRef` for `fitView()` and
  `toImage()`, `view` for initial framing, and `layoutKey` to reset remembered
  positions between isolated workspaces.
- Controlled selection uses `selectedNodeId` and `onNodeSelect`. `onNodeMove`
  reports individual drags without mutating your objects. `onGroupMove`
  reports whole-group drags. `onNodeActivate` fires on double-click or `Enter`
  on the selected node.
- Keyboard controls: arrow keys select nodes, `Enter` activates the selected
  node, `Escape` clears selection, and `F` fits the view.
- The canvas renderer loads only in the browser, so importing the package
  during SSR is safe. Fonts use `system-ui` and no global stylesheet is
  installed. Drawing pauses after settling or fading, and while hidden or
  offscreen.

## Live motion

The first nonempty snapshot appears immediately, including after a `layoutKey`
change. Keep IDs stable between updates. New cards fade in and grow from 92%
to full size. A child connected by a `spawn` edge starts slightly closer to
its parent. Edges draw toward their targets, and guided group outlines expand
as cards arrive. These effects leave the layout coordinates intact.

Running cards pulse. Completion adds a brief glint and an error flashes red.
Dropping a card from `nodes` immediately removes it from hit testing and the
simulation while its image fades away. If you supply `activity.enteredAt` or
`activity.removedAt`, that timestamp controls the corresponding fade instead.

Both `ActivityGraph` and `ActivityExplorer` accept a partial `GraphMotion`
object. These are the defaults in milliseconds.

```tsx
<ActivityGraph
  nodes={nodes}
  edges={edges}
  motion={{ enterMs: 300, edgeMs: 250, exitMs: 300, successMs: 500, errorMs: 400, pulse: true }}
/>
```

Use `motion={{ pulse: false }}` to keep a static running indicator, or set any
duration to zero to skip that effect. The graph honors the system reduced-motion
preference by default. Pass `motion={false}` to disable motion for everyone.

## Performance notes

- The hit (pointer) canvas is refreshed straight after a drop, a settle and a
  pan or zoom, so a card dropped somewhere can be grabbed there at once
  (force-graph otherwise repaints it at most every 800 ms).
- Running indicators use a transparent canvas capped at 30 frames per second
  while the graph is settled. Only visible active cards pulse. The main canvas
  can pause between updates, and both layers pause while hidden. When the last
  pulse stops, the overlay releases its pixel buffer.
- Above 150 nodes, transitions request at most 30 extra paints per second.
  Dragging, zooming and layout ticks can still repaint at the display rate.
- In `layoutMode="guided"` a drop pins the card and repaints; it does not
  restart the force simulation (`cooldownTicks` is 1, the collision force is off).
- A data-only update (labels, status, activity) keeps the existing graph and
  repaints; only an added or removed node or edge hands the renderer a new
  graph. Existing cards never move.
- Canvas callbacks keep stable identities, group hulls are cached per layout
  version, and the glow (`shadowBlur`) is not drawn when `reducedMotion` is set or the
  graph has more than 150 nodes.
- `fitView` pads by half a card plus a margin (capped at a quarter of the canvas).

## Canvas theming

Every canvas color (node fills, borders, text, edge lines, arrows, labels, the
traveling-call dot, and group hull fallback colors) comes from a
`GraphTheme`, passed as `Partial<GraphTheme>` on `ActivityGraphProps.theme`.
Unset fields fall back to `DEFAULT_GRAPH_THEME` (the exact look you get by
omitting `theme` entirely), so a partial override only touches what it names:

```tsx
import { ActivityGraph, DEFAULT_GRAPH_THEME, type GraphTheme } from '@atriarch-systems/tracery-visualizer';

const oceanGraph: Partial<GraphTheme> = {
  ...DEFAULT_GRAPH_THEME,
  nodeAccentFallback: '#3fc6ff',
  nodeFillActive: '#123246',
  edgeAccentFallback: '#3fc6ff',
  travelingDot: '#c8f2ff',
};

<ActivityGraph nodes={nodes} edges={edges} theme={oceanGraph} />;
```

A node's own `presentation.accent` and a group's own `accent` always win over
the theme's fallback accent fields (`nodeAccentFallback` and `groupAccentFallback`). The theme only supplies a color when the consumer's data
supplied none. `resolveGraphTheme(partial?)` (used internally, and available
to consumers building layered themes) fills in every unset field explicitly.

A node's accent bar and detail text show its `presentation.accent` only while it is
active and fade back to `nodeAccentIdle` afterwards. When the accent carries meaning
that outlives activity (a finished step's state, say), set `nodeAccentIdleMix` between
0 (the default) and 1 to keep that much of the accent on idle cards.

## Guided placement

`placeBranches(nodes, edges, previousPositions)` returns new node positions and a
position map to pass to the next update. It places new cards beside their first
observed parent and preserves the slots of existing cards. Consumer-owned
`layout` hints can specify `parentId`, a vertical `lane` (90 units per lane),
and a `leaf`/`group` for compact ordered siblings. Root anchors form a left column.
The helper does not interpret agent kinds or treat repeated/return edges as
new parents. Missing parents and cycles still produce finite positions.

Use the result with `layoutMode="guided"`. Established cards retain their
positions, including manually arranged cards; links do not exert force. The
normal force layout remains the default. Reset the position map and change
`layoutKey` when switching layout modes. The consumer decides whether to pan
or fit a growing graph.

`placeBranches` picks a node's placement parent from `node.layout?.parentId`, else the first
edge whose `target` is that node. Edges with `kind: 'data'` are skipped when looking for a
parent (a data dependency is not a call chain); `'spawn'` edges (and the default `'call'`) are
valid parents.

`data` edges between siblings (nodes with the same placement parent) order them into columns:
a node goes to the right of the furthest sibling it reads from, on that sibling's row (a `lane`
hint still sets the row), and is placed after those siblings. A pipeline whose steps are all
called by one parent therefore reads left to right instead of stacking in one column. A data
edge from a node with another parent does not move the node, and a data cycle between siblings
still produces finite positions.

## Groups and traces

`ActivityNode.group` and `ActivityGraphProps.groups` draw a presentation-only cluster: a rounded
hull behind a group's member cards, with the group's `label` at its top-left corner. Groups never
feed into force layout or `placeBranches`; two nodes in the same group are laid out exactly as if
`group` were absent, and the hull is drawn under them from the current node positions each frame.

```tsx
<ActivityGraph nodes={nodes} edges={edges} groups={[
  { id: 'trace-child-7', label: 'Subagent: pricing lookup', accent: '#8bb971' },
  { id: 'trace-child-8', label: 'Subagent: inventory check', dimmed: true },
]} />
```

A one- or two-member group draws a padded, rounded bounding rectangle (a true hull is a
visually thin sliver at that size); three or more members draw a rounded convex hull around
the padded card boxes. `dimmed: true` renders that group's hull and every member node at 45%
alpha. Use it to recede ancestor flows behind the flow in focus. A group with no current
members draws nothing.

### Draggable groups

In `layoutMode="guided"` (the only mode where node positions are pinned at all), clicking and
dragging inside a group's hull (anywhere in its padded background, away from every node)
moves every member of that group together, preserving their positions relative to each other.
A click that lands on a node instead is never hijacked: individual nodes keep dragging exactly
as before, independently, whether or not they belong to a group, and a group drag never blocks
a later individual drag or vice versa. In `layoutMode="force"` this does nothing extra; hulls
stay non-interactive and panning is unaffected. While the pointer hovers a hull's background in
guided mode the cursor shows `grab`, and `grabbing` once a drag actually starts, so the
affordance is discoverable without reading this section. A plain click (no movement past a
small threshold) on hull-covered background deselects the current node, matching a click on
truly empty background.

```tsx
<ActivityGraph nodes={nodes} edges={edges} layoutMode="guided" groups={groups}
  onNodeMove={(node, position) => savePosition(node.id, position)}
  onGroupMove={(group, positions) => {
    for (const p of positions) savePosition(p.id, p);
  }} />
```

`onGroupMove(group, positions)` fires once, at the end of a successful group drag, with every
moved member's final `{ id, x, y }`. Every one of those members also gets its own `onNodeMove`
call in the same shape an individual drag already produces (an anchored member snaps back to
its home position instead, exactly like an anchored node's own individual drag, and is excluded
from both callbacks since it never actually moved). `onGroupMove` is additional, not a
replacement, so existing `onNodeMove`-based persistence needs no changes to pick up a whole
group's move. It is optional; omit it and a group drag behaves like a bundle of individual
drags with nothing extra to observe.

`ActivityEdge.kind` distinguishes three relationships, default `'call'`. `'data'` draws a dashed
line and is excluded from `placeBranches` parent selection and from force-link pull. `'spawn'`
draws slightly thicker in the edge's accent color with a small hollow circle at the source end. It is the
convention for "this flow spawned that one", and like `'data'`, it gets force-link strength 0 so
spawned subgraphs don't get yanked back toward their spawner.

`ActivityGraphProps.onNodeActivate` fires with the node when a user double-clicks it (two
`onNodeClick`s on the same node within 350ms; react-force-graph-2d has no native dblclick) or
presses Enter while that node is selected. A trace explorer can use it to jump into a spawned
child flow's group.

## Ecosystem

This component works standalone with any data source. For the full Tracery
Graph stack, try the [live browser demo](https://atriarch.systems/demos/tracery/),
read the [Tracery Graph overview](https://atriarch.systems/apps/tracery/), or
follow the [agent integration guide](https://github.com/Atriarch-Systems/tracery-graph/blob/main/docs/AGENTS.md).

- [`@atriarch-systems/tracery-core`](https://www.npmjs.com/package/@atriarch-systems/tracery-core): wire contract, validation, journal, reducers, and projection.
- [`@atriarch-systems/tracery-client`](https://www.npmjs.com/package/@atriarch-systems/tracery-client): TypeScript emitter SDK, `HubClient`, and `ShareClient`.
- [`@atriarch-systems/tracery-react`](https://www.npmjs.com/package/@atriarch-systems/tracery-react): embeddable `ActivityExplorer` component and hooks.
- [`@atriarch-systems/tracery-visualizer`](https://www.npmjs.com/package/@atriarch-systems/tracery-visualizer): standalone React canvas graph component.
- [`@atriarch-systems/tracery-hub`](https://www.npmjs.com/package/@atriarch-systems/tracery-hub): self-hosted server and web UI ([Docker Hub](https://hub.docker.com/r/atriarchsystems/tracery-hub)).

## Development

To build and test from a checkout of the
[Tracery Graph repository](https://github.com/Atriarch-Systems/tracery-graph):

```sh
npm ci
npm run build -w @atriarch-systems/tracery-visualizer
npm test -w @atriarch-systems/tracery-visualizer
```

`npm pack -w @atriarch-systems/tracery-visualizer` writes a local tarball
(named after the package and its current version) that you can install into
another project with `npm install ./<tarball>`. The package's Node tests cover
layout, drawing helpers and the theme contract; pointer interactions such as
group dragging are covered by the hub UI's Playwright suite.

## License

This package is licensed under the
[Apache License, Version 2.0](https://github.com/Atriarch-Systems/tracery-graph/blob/main/LICENSE). Copyright 2026 Atriarch Systems.

Apache-2.0 permits use, modification, redistribution, and commercial use,
provided the `LICENSE` and `NOTICE` files are retained in copies or
substantial portions of the software, and it includes an express patent
grant from contributors to users. The software is provided as is, without
warranty, subject to the license's terms. No visible application badge is
required.

The graph engine is [React Force Graph](https://github.com/vasturiano/react-force-graph)
by Vasco Asturiano (MIT). This package also uses
[D3 Force](https://github.com/d3/d3-force) by Mike Bostock (ISC).
Dependencies remain under their respective licenses; preserve applicable upstream
notices when distributing them. These acknowledgments do not replace their licenses.

## Support

Tracery Graph is free and open source. If it saves you time, [buy me a coffee](https://ko-fi.com/demonslyr).
