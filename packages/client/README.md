# @atriarch-systems/tracery-client

Send activity events to [Tracery Graph](https://github.com/Atriarch-Systems/tracery-graph)
from JavaScript or TypeScript. Use `ActivityTracer` to record work and
`HubClient` to query flows or subscribe to live updates.

## Install

```sh
npm install @atriarch-systems/tracery-client
```

## Trace a task and its child flow

Save this as `trace.mjs`. Start a local hub with
`npx @atriarch-systems/tracery-hub`, then run `node trace.mjs` in a second terminal.

```js
import { ActivityTracer, httpTransport } from '@atriarch-systems/tracery-client';

const tracer = new ActivityTracer({
  transport: httpTransport({
    baseUrl: 'http://127.0.0.1:8971',
    apiKey: process.env.TRACERY_API_KEY,
  }),
  actor: { id: 'agent:main', kind: 'agent' },
});

const flow = tracer.startFlow({ label: 'Prepare a report' });
const task = flow.start({ node: 'planner', name: 'Find sources', parent: flow.rootOp });
const child = tracer.startFlow({
  label: 'Search the catalog',
  actor: { id: 'agent:research', kind: 'subagent' },
  link: flow.spawnLink(task),
});
const search = child.start({ node: 'catalog', name: 'Search', kind: 'tool', parent: child.rootOp });
search.end({ context: { matches: 3 } });
child.end();
task.end();
flow.end();
await tracer.close();
```

Open [the explorer](http://127.0.0.1:8971/ui/), select **Prepare a report**,
and switch to **Whole trace**. The planner and research agent connect with a
spawn edge, and both sub-steps connect to their flow root because `parent` is
set explicitly. For a worker in a different process, serialize the return
value of `flow.spawnLink(task)` and pass it as the child flow's `link`.

Local mode needs no key. For a hub with authentication, set
`TRACERY_API_KEY` to a key with the `ingest` role. Always call
`await tracer.close()` (or `await tracer.flush()`) in short-lived scripts:
the periodic flush timer calls `unref()` in Node.js, so exiting early drops
queued events.

## API

- `ulid()` returns a 26-character Crockford-base32 ULID, monotonic within a
  millisecond. It has no external dependencies.
- `ActivityTracer` owns the event queue and flush timer. Constructor:
  `new ActivityTracer({ transport, actor?, flushIntervalMs = 250, maxBatch = 500, maxQueue = 10000, clock? })`.
  `tracer.dropped` counts only local queue drops past `maxQueue`, not
  transport drops. `tracer.flush()` drains the queue now. `tracer.close()`
  flushes remaining events, stops the timer, and closes the transport.
  Events emitted after `close()` are ignored.
- `tracer.startFlow(options)` requires an options object (pass `{}` at
  minimum): `{ id?, label?, link?, context?, actor? }`. It starts a flow and
  its root op (`root: true`, `node` defaults to `actor?.id ?? 'flow'`,
  `name: 'flow'`, `kind` defaults to `actor?.kind ?? 'agent'`).
- `flow.start({ node, name, kind?, label?, parent?, relation?, dataFrom?, context?, tags? })`
  starts a non-root op. Pass an `Op` instance as `parent` to draw a call edge.
  The TypeScript client never infers `parent` from call order, and it does
  not accept a raw `parentOp` string. To link across processes, start a child
  flow with `link: flow.spawnLink(op)` or emit raw `ActivityEvent` objects.
  Returns an `Op` with `update()`, `annotate()`, and
  `end({ status?, context?, durationMs? })`. `durationMs` comes from the
  clock's monotonic reading unless you pass it. `status` defaults to
  `'success'`. `update()` is ignored after `end()`.
- `flow.spawnLink(op?)` returns the `ActivityLink` a subagent flow needs to
  attach to this flow: `{ parentFlow, parentOp, parentNode, trace? }`. It
  defaults to spawning from the flow's root op. `trace` is included when this
  flow knows its trace id client-side (no link of its own, or an explicit
  `link.trace`). Otherwise the hub resolves the trace by walking ancestors.
- `flow.end({ status?, context? })` ends the flow's root op.

### Transports

- `httpTransport({ baseUrl, apiKey?, workspace?, fetch?, retries = 5, backoffMs = 200, timeoutMs = 10000 })`
  posts batches to `${baseUrl}/v1/events` with a bearer token when `apiKey` is
  set. It retries network errors, timeouts, and 5xx responses with capped,
  jittered exponential backoff (max 10 s). It treats any 2xx response
  (including `207` partial-accept) as done, drops 4xx responses and exhausted
  retries, and never throws into the caller.
- `memoryTransport()` records every batch on `.batches` (readonly array of
  arrays) for tests.
- `journalTransport(journal)` calls `journal.append(events)`, feeding
  [`@atriarch-systems/tracery-core`](https://www.npmjs.com/package/@atriarch-systems/tracery-core)'s
  `Journal` directly with no hub.

### HubClient (read side)

```ts
import { HubClient } from '@atriarch-systems/tracery-client';

const hub = new HubClient({ baseUrl: 'https://tracery.example.com', apiKey: '...' });
const { flows } = await hub.listFlows({ limit: 20, status: 'running' });
if (!flows.length) throw new Error('No running flows');
const flow = await hub.getFlow(flows[0].id);
const trace = await hub.getTrace(flow.trace);
const dispose = hub.live({ trace: flow.trace }, (frame) => console.log(frame));
// later: dispose();
```

`listFlows`, `getFlow`, `getTrace`, `events(flow, after?)`, and
`traceEvents(trace)` map to the hub's `GET /v1/...` endpoints.
`hub.shares.{create, list, revoke, uploadPreview}` manages share links.
`live(filter, onFrame, liveOptions?)` opens `WS /v1/live`, reconnects with
jittered exponential backoff (capped at 10 s) from the last cursor seen, and
returns a disposer. It works in Node.js (global `fetch` and `WebSocket`) and
browsers. Pass `{ fetch, WebSocket }` to override either.

### ShareClient (public share links)

Read a single shared flow or trace without an API key. The share token is the
entire credential.

```ts
import { ShareClient } from '@atriarch-systems/tracery-client';

const share = new ShareClient({ baseUrl: 'https://tracery.example.com', token });
const meta = await share.meta();
const frame = await share.events();
if (meta.mode === 'live') {
  const dispose = share.live((next) => console.log(next));
  // later: dispose();
}
```

Available methods: `meta()`, `flow()`, `trace()`, `events(after?)`,
`previewUrl()`, and `live(onFrame, liveOptions?)`.

### Response types

`HubClient` and `ShareClient` return the hub's JSON response bodies:

- `FlowSummary` (`getFlow`, and each entry of `listFlows().flows`) stores
  `ops` and `nodes` as plain objects keyed by id, plus `edges`.
- `Trace` (`getTrace`) holds `root`, its member `flows`, parent-to-child
  `links`, and `missing` parent flow ids that were referenced but never
  received.
- `ListFlowsResult` (`listFlows`) is `{ flows, nextBefore? }`, newest first.
  Pass `nextBefore` as `before` to fetch the next page. It is absent on the
  last page.

These differ from `@atriarch-systems/tracery-core`'s in-process `Flow` and
`Trace`, whose `ops` and `nodes` are `Map` instances. Calling `.get()` on a
`HubClient` response fails at runtime. `NodeRecord`, `OpRecord`,
`EdgeRecord`, `TimelineEntry`, `FlowStatus`, and `NodeStatus` are the same
types exported by core.

## Ecosystem

Try the [live browser demo](https://atriarch.systems/demos/tracery/), read the
[Tracery Graph overview](https://atriarch.systems/apps/tracery/), or follow the
[agent integration guide](https://github.com/Atriarch-Systems/tracery-graph/blob/main/docs/AGENTS.md).

- [`@atriarch-systems/tracery-core`](https://www.npmjs.com/package/@atriarch-systems/tracery-core): wire contract, validation, journal, reducers, and projection.
- [`@atriarch-systems/tracery-client`](https://www.npmjs.com/package/@atriarch-systems/tracery-client): TypeScript emitter SDK, `HubClient`, and `ShareClient`.
- [`@atriarch-systems/tracery-react`](https://www.npmjs.com/package/@atriarch-systems/tracery-react): embeddable `ActivityExplorer` component and hooks.
- [`@atriarch-systems/tracery-visualizer`](https://www.npmjs.com/package/@atriarch-systems/tracery-visualizer): standalone React canvas graph component.
- [`@atriarch-systems/tracery-hub`](https://www.npmjs.com/package/@atriarch-systems/tracery-hub): self-hosted server and web UI ([Docker Hub](https://hub.docker.com/r/atriarchsystems/tracery-hub)).
