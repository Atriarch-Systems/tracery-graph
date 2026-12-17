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
const task = flow.start({ node: 'planner', name: 'Find sources' });
const child = tracer.startFlow({
  label: 'Search the catalog',
  actor: { id: 'agent:research', kind: 'subagent' },
  link: flow.spawnLink(task),
});
const search = child.start({ node: 'catalog', name: 'Search', kind: 'tool' });
search.end({ context: { matches: 3 } });
child.end();
task.end();
flow.end();
await tracer.close();
```

Open [the explorer](http://127.0.0.1:8971/ui/), select **Prepare a report**
and switch to the whole trace. The planner and research agent are connected
by a spawn edge. For a worker in a different process, pass the result of
`flow.spawnLink(task)` to that worker and use it as the child flow's `link`.

Local mode needs no key. For a hub with authentication, set
`TRACERY_API_KEY` to a key with the `ingest` role.

## API

- `ulid()` — a 26-character Crockford-base32 ULID, monotonic within a
  millisecond. No dependency.
- `ActivityTracer` — owns the event queue and flush timer.
  `new ActivityTracer({ transport, actor?, flushIntervalMs = 250, maxBatch = 500, maxQueue = 10000, clock? })`.
  `tracer.dropped` counts events dropped because the queue exceeded
  `maxQueue`. `tracer.flush()` drains the queue now; `tracer.close()` flushes,
  stops the timer, and closes the transport.
- `tracer.startFlow({ id?, label?, link?, context?, actor? })` — starts a flow
  and its root op (`root: true`, `node` defaults to `actor?.id ?? 'flow'`,
  `name: 'flow'`, `kind` defaults to `actor?.kind ?? 'agent'`). Returns a
  `Flow`.
- `flow.start({ node, name, kind?, label?, parent?, relation?, dataFrom?, context?, tags? })`
  — starts a non-root op. Pass an existing `Op` as `parent` to set
  `parentOp`/`parentNode` explicitly (never inferred from call order).
  Returns an `Op` with `update()`, `annotate()`, and `end({ status?, context?, durationMs? })`
  (`durationMs` is computed from the clock's monotonic reading unless given;
  `status` defaults to `'success'`).
- `flow.spawnLink(op?)` — returns the `ActivityLink` a subagent flow needs to
  attach to this one (`{ parentFlow, parentOp, parentNode, trace? }`).
  Defaults to spawning from the flow's root op. `trace` is included when this
  flow can resolve its own trace id client-side (it has no link of its own,
  or it was given an explicit `link.trace`); otherwise it's left for the hub.
- `flow.end({ status?, context? })` — ends the flow's root op.

### Transports

- `httpTransport({ baseUrl, apiKey?, workspace?, fetch?, retries = 5, backoffMs = 200 })`
  — POSTs batches to `${baseUrl}/v1/events` with a bearer token when configured.
  Retries network errors and 5xx with exponential backoff; 4xx is dropped,
  not retried. Never throws into the caller.
- `memoryTransport()` — records every batch on `.batches` (readonly array of
  arrays); for tests.
- `journalTransport(journal)` — calls `journal.append(events)`, feeding
  `@atriarch-systems/tracery-core`'s `Journal` directly for the library-only usage
  mode (no hub).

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
`traceEvents(trace)` map directly onto the hub's `GET /v1/...` endpoints.
`live(filter, onFrame)` opens `WS /v1/live`, reconnects with exponential
backoff (capped at 10s) from the last cursor it saw on disconnect, and
returns a disposer. Works in Node (global `fetch`/`WebSocket`) and in
browsers; pass `{ fetch, WebSocket }` to override either.

### Response types

`HubClient` returns the hub's JSON response bodies:

- `FlowSummary` (`getFlow`, and each entry of `listFlows().flows`) is a flow
  with its `ops` and `nodes` as plain objects keyed by id, plus its `edges`.
- `Trace` (`getTrace`) holds the trace's `root` flow id, its member `flows`,
  the parent/child `links` between them, and `missing` parent flow ids that
  were referenced but never received.
- `ListFlowsResult` (`listFlows`) is `{ flows, nextBefore? }`, newest first.
  Pass `nextBefore` as `before` to fetch the next page; it is absent on the
  last page.

These differ from `@atriarch-systems/tracery-core`'s in-process `Flow` and
`Trace`, whose `ops` and `nodes` are `Map`s: a `Map` does not survive JSON.
`NodeRecord`, `OpRecord`, `EdgeRecord`, `TimelineEntry`, `FlowStatus` and
`NodeStatus` are the same types core exports.
