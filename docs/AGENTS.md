# Agent integration guide for Tracery Graph

Use this document when you are integrating Tracery Graph into another codebase. If you are editing the `tracery-graph` repository itself, read [CLAUDE.md](../CLAUDE.md) instead.

## Choose the right package

| Integration goal | Install | Main imports | Reference |
|---|---|---|---|
| Send events from TypeScript or Node.js, or query a hub | `npm install @atriarch-systems/tracery-client` | `ActivityTracer`, `httpTransport`, `journalTransport`, `HubClient`, `ShareClient` | [packages/client/README.md](../packages/client/README.md) |
| Send events from Python (3.11+, stdlib only) | `python -m pip install ./tracery-graph/clients/python` (checkout only until PyPI) | `ActivityTracer`, `HttpTransport`, `MemoryTransport` from `atriarch.tracery` | [clients/python/README.md](../clients/python/README.md) |
| Send events from any other language | No SDK required | `POST /v1/events` with `ActivityBatch` JSON | [Wire contract](#wire-contract-and-invariants) |
| Run the self-hosted hub server and web UI | `npx @atriarch-systems/tracery-hub` or `atriarchsystems/tracery-hub:latest` | CLI binary `tracery-hub`, HTTP/WS API, `/ui/` | [apps/hub/README.md](../apps/hub/README.md) |
| Embed the full explorer in React 18 or 19 | `npm install @atriarch-systems/tracery-react @atriarch-systems/tracery-core` | `ActivityExplorer`, `useHubSource`, `useJournalSource`, `useShareSource`, `THEME_PRESETS` | [packages/react/README.md](../packages/react/README.md) |
| Draw a custom live graph in React without Tracery events | `npm install @atriarch-systems/tracery-visualizer` | `ActivityGraph`, `placeBranches`, `DEFAULT_GRAPH_THEME` | [packages/visualizer/README.md](../packages/visualizer/README.md) |
| Validate, store, reduce, or project events without React | `npm install @atriarch-systems/tracery-core` | `validateEvent`, `validateBatch`, `Journal`, `buildFlows`, `assembleTrace`, `project` | [packages/core/README.md](../packages/core/README.md) |

All npm packages require Node.js 22.13 or later and ship as ESM (`"type": "module"`).

## Canonical integration recipes

### 1. TypeScript emitter with parent, tool calls, and linked subagent

```ts
import { ActivityTracer, httpTransport } from '@atriarch-systems/tracery-client';

const tracer = new ActivityTracer({
	transport: httpTransport({
		baseUrl: process.env.TRACERY_HUB_URL ?? 'http://127.0.0.1:8971',
		// Omit apiKey for a local loopback hub. Pass an ingest-role key when the hub configures TRACERY_API_KEYS.
		apiKey: process.env.TRACERY_API_KEY || undefined,
	}),
	actor: { id: 'agent:orchestrator', kind: 'agent' },
});

const flow = tracer.startFlow({ label: 'Triage issue' });

// Always pass `parent` explicitly in TypeScript. Omitting `parent` creates no edge.
const plan = flow.start({
	node: 'llm:planner',
	name: 'llm.call',
	kind: 'llm',
	parent: flow.rootOp,
});
plan.update({ context: { tokens: 420 } });
plan.end({ status: 'success', context: { model: 'example-model' } });

// Serialize `link` (plain JSON) and hand it to another process, queue job, or subagent task.
const link = flow.spawnLink(plan);

// In the child worker (same or different process):
const subFlow = tracer.startFlow({
	label: 'Search docs',
	link,
	actor: { id: 'agent:orchestrator/sub:search', kind: 'subagent' },
});
const search = subFlow.start({
	node: 'tool:docs',
	name: 'tool.call',
	kind: 'tool',
	parent: subFlow.rootOp,
});
try {
	// Run the tool call here.
	search.end({ status: 'success', context: { hits: 4 } });
} catch (err) {
	search.end({ status: 'error', context: { error: err instanceof Error ? err.name : 'Error' } });
	throw err;
} finally {
	subFlow.end();
}

flow.end();
// Required before a short-lived process exits. The background flush timer is unref'd.
await tracer.close();
```

### 2. Python emitter with `contextvars` parenting and subagent link

All constructor and method arguments shown below are keyword-only (`*`) in the Python SDK.

```python
import os
from atriarch.tracery import ActivityTracer, HttpTransport

tracer = ActivityTracer(
	transport=HttpTransport(
		base_url=os.environ.get("TRACERY_HUB_URL", "http://127.0.0.1:8971"),
		api_key=os.environ.get("TRACERY_API_KEY") or None,
	),
	actor={"id": "agent:orchestrator", "kind": "agent"},
)

flow = tracer.start_flow(label="Triage issue")
# First op inside a flow needs explicit parent=flow.root_op.
with flow.op(node="llm:planner", name="llm.call", kind="llm", parent=flow.root_op) as plan:
	plan.update(context={"tokens": 420})
	# Nested ops inside `with flow.op(...)` inherit `plan` automatically on the same thread/task.
	with flow.op(node="tool:search", name="tool.call", kind="tool") as search:
		search.update(context={"hits": 4})

	link = flow.spawn_link(plan)
	sub_flow = tracer.start_flow(
		label="Verify findings",
		actor={"id": "agent:orchestrator/sub:verify", "kind": "subagent"},
		link=link,
	)
	with sub_flow.op(node="tool:check", name="tool.call", kind="tool", parent=sub_flow.root_op):
		pass
	sub_flow.end()

flow.end()
tracer.close()
```

### 3. Raw HTTP ingest (any language)

Send `POST /v1/events` with `content-type: application/json`. When the hub uses API keys, add `Authorization: Bearer <key>` (with the `ingest` role).

```json
{
	"v": 1,
	"events": [
		{
			"v": 1,
			"id": "01J00000000000000000000001",
			"ts": 1766130000000,
			"flow": "flow-1",
			"op": "op-root",
			"node": "agent:main",
			"type": "start",
			"name": "flow",
			"kind": "agent",
			"label": "Handle request",
			"root": true,
			"actor": { "id": "agent:main", "kind": "agent" }
		},
		{
			"v": 1,
			"id": "01J00000000000000000000002",
			"ts": 1766130000100,
			"flow": "flow-1",
			"op": "op-tool-1",
			"node": "tool:search",
			"type": "start",
			"name": "tool.call",
			"kind": "tool",
			"parentOp": "op-root",
			"parentNode": "agent:main"
		},
		{
			"v": 1,
			"id": "01J00000000000000000000003",
			"ts": 1766130000450,
			"flow": "flow-1",
			"op": "op-tool-1",
			"node": "tool:search",
			"type": "end",
			"name": "tool.call",
			"status": "success",
			"durationMs": 350,
			"context": { "hits": 5 }
		},
		{
			"v": 1,
			"id": "01J00000000000000000000004",
			"ts": 1766130000500,
			"flow": "flow-1",
			"op": "op-root",
			"node": "agent:main",
			"type": "end",
			"name": "flow",
			"status": "success",
			"durationMs": 500
		}
	]
}
```

### 4. Embed `ActivityExplorer` in React (from a hub or in-process)

Hub-backed explorer (start the hub with `TRACERY_ALLOWED_ORIGINS=http://localhost:5173` matching your app's exact origin):

```tsx
import { ActivityExplorer, THEME_PRESETS, useHubSource } from '@atriarch-systems/tracery-react';

export function TraceView() {
	const source = useHubSource({
		baseUrl: 'http://127.0.0.1:8971',
		workspace: 'default',
		// Omit apiKey for a local hub; pass a read-role key when keys are enabled.
	});

	// Always wrap ActivityExplorer in a container with explicit height.
	return (
		<div style={{ height: '100vh' }}>
			<ActivityExplorer source={source} theme={THEME_PRESETS.dark} />
		</div>
	);
}
```

In-process explorer with no hub:

```tsx
import { useMemo } from 'react';
import { Journal } from '@atriarch-systems/tracery-core';
import { ActivityTracer, journalTransport } from '@atriarch-systems/tracery-client';
import { ActivityExplorer, useJournalSource } from '@atriarch-systems/tracery-react';

export function EmbeddedTraceView() {
	const { journal } = useMemo(() => {
		const j = new Journal({ maxEvents: 20_000 });
		const tracer = new ActivityTracer({
			transport: journalTransport(j),
			actor: { id: 'agent:browser', kind: 'agent' },
		});
		const flow = tracer.startFlow({ label: 'Browser task' });
		flow.start({ node: 'tool:parse', name: 'tool.call', kind: 'tool', parent: flow.rootOp }).end();
		flow.end();
		void tracer.flush();
		return { journal: j };
	}, []);

	const source = useJournalSource(journal);
	return (
		<div style={{ height: 600 }}>
			<ActivityExplorer source={source} />
		</div>
	);
}
```

### 5. Query flows or traces from Node.js or a browser

```ts
import { HubClient } from '@atriarch-systems/tracery-client';

const hub = new HubClient({ baseUrl: 'http://127.0.0.1:8971' });
const { flows } = await hub.listFlows({ limit: 10 });
if (flows.length > 0) {
	const summary = await hub.getFlow(flows[0].id);
	// summary.nodes and summary.ops are plain Record objects, not Map instances.
	console.log(Object.keys(summary.nodes), summary.edges.length);
}
```

## Wire contract and invariants

- **Envelope:** `{ "v": 1, "workspace"?: string, "events": ActivityEvent[] }`.
- **Required fields on every `ActivityEvent`:** `v` (`1`), `id` (unique string, dedup key), `ts` (finite epoch ms), `flow`, `op`, `node`, `type` (`"start" | "update" | "end" | "annotate"`), `name`.
- **Root op:** Set `root: true` on the flow's root `start` event. Without a root `start`, the reducer marks the flow `partial: true` and `status: "unknown"`.
- **Edges:** Recorded only on `type: "start"` events. Set both `parentOp` and `parentNode` for call edges (`relation` defaults to `"invoke"`), or `dataFrom` for a dashed data edge.
- **Child flow linking:** Put `link: { parentFlow, parentOp?, parentNode?, trace? }` on the child flow's root `start` event. It is ignored on non-root events.
- **Idempotency and ordering:** Duplicate `id` values are ignored safely. Inside a flow, events sort by `(ts, seq ?? 0, arrival)`. `start` and `end` are first-wins. `context` shallow-merges across `start`, `update`, and `end`. `annotate` appends a timeline entry without merging `context` or changing `status`.
- **Limits (`ACTIVITY_LIMITS`):** 1000 events per batch, 64 KiB per serialized event, 256-character max `id`, 32 max `tags`, 32 max `context` nesting depth, 10,000 max JSON nodes inside one `context`.
- **Known node `kind` values in `defaultCatalog`:** `agent`, `subagent`, `llm`, `tool`, `memory`, `guard`, `human`, `service` (any other value renders with a generic fallback card).
- **Redaction discipline:** Do not put raw prompts, credentials, or PII in `context` unless the target hub is scoped for them. Share links hide `context` values by default, but node ids, labels, and op names stay visible.
- **OpenAPI schema:** The pre-generated OpenAPI 3.1 document ships inside `@atriarch-systems/tracery-hub` as `openapi.json` (`node_modules/@atriarch-systems/tracery-hub/openapi.json`) and is served at `GET /v1/openapi.json` only when `TRACERY_OPENAPI=1`.

## Gotchas checklist

Check these before debugging a blank graph or missing edge:

1. **Missing `parent` produces orphan nodes in TypeScript.** `flow.start({ node, name })` sets `parentOp` and `parentNode` only when you pass `parent: someOp` (such as `parent: flow.rootOp`). It never infers parentage from call order.
2. **Python `contextvars` applies only inside `with flow.op(...)`.** The first op in a Python flow still needs `parent=flow.root_op`. For background threads created with `threading.Thread`, propagate context with `contextvars.copy_context()`.
3. **Raw HTTP requires `parentNode`, not only `parentOp`.** The flow reducer builds edges from `parentNode` on `type: "start"` events so edges can render before the parent op arrives. Sending `parentOp` without `parentNode` creates no edge.
4. **TypeScript `tracer.startFlow({})` requires an options object.** Pass `{}` at minimum. In Python, `ActivityTracer`, `HttpTransport`, `flow.start`, and `flow.op` require keyword arguments.
5. **Short-lived processes lose buffered events without `close()`.** `ActivityTracer` flushes every 250 ms using an `unref()`'d timer in Node and a daemon thread in Python. Always call `await tracer.close()` (TS) or `tracer.close()` (Python) before exiting.
6. **Transports drop errors silently by design.** `httpTransport` and `HttpTransport` never throw into caller code. They retry network errors and 5xx responses, drop 4xx responses, and treat HTTP `207` (partial rejection) as accepted. `tracer.dropped` counts only local queue overflow (`maxQueue`), not HTTP rejections.
7. **After `close()` or `op.end()`, writes no-op silently.** Events emitted after `tracer.close()` are ignored. Calls to `op.update()` after `op.end()` are ignored, though `op.annotate()` still emits.
8. **Cross-process grandchildren and `link.trace`.** `flow.spawnLink(op)` populates `link.trace` only when the parent flow is a trace root or already has `link.trace`. If a grandparent flow may never reach the same hub, pass `trace` explicitly on `link`.
9. **Local hub auth and workspace rules.** Omit `apiKey` against a local loopback hub. In local mode, passing any `workspace` other than `"default"` fails with `400 workspace_not_local`. Non-loopback hubs (including Docker) refuse to boot without `TRACERY_API_KEYS`/`TRACERY_API_KEYS_FILE` or `TRACERY_AUTH=none`.
10. **Python `HttpTransport` refuses HTTP redirects.** Point `base_url` at the final hub URL (exact scheme and host) so bearer tokens are not stripped or refused on redirect.
11. **Browser CORS rejects unlisted origins.** For browser apps calling a hub on another origin, set `TRACERY_ALLOWED_ORIGINS` to exact comma-separated `http(s)` origins with scheme, host, and port, and no trailing slash, path, or wildcard. Invalid values stop the hub at boot.
12. **`ActivityExplorer` collapses to 0 px without a sized parent.** Its root style sets `height: '100%'`. Always wrap it in a container with an explicit height (for example `style={{ height: '100vh' }}`).
13. **`core` returns `Map`, `HubClient` returns plain objects.** `@atriarch-systems/tracery-core`'s `Flow.nodes` and `Flow.ops` are `ReadonlyMap` instances. `HubClient.getFlow()` and `listFlows()` return `FlowSummary` where `nodes` and `ops` are plain `Record` objects. Calling `.get()` on a `HubClient` result throws at runtime.
14. **Memoize callbacks and options passed to React hooks.** Changing option references on `useHubSource` (such as an inline `fetch` wrapper) reconnects the WebSocket. Memoize `nodeDetail` and `nodeFooter` on `ActivityExplorer` to avoid recomputing card text on every render.

## Verify your integration

Run these checks against a local hub to prove events arrived cleanly with no partial flow or dropped edges:

```sh
# 1. Confirm the hub is healthy and inspect its auth mode.
curl -sf http://127.0.0.1:8971/healthz
curl -sf http://127.0.0.1:8971/v1/info

# 2. Fetch your flow and confirm partial is false, status is complete, and edges is non-empty.
curl -sf http://127.0.0.1:8971/v1/flows/<flow-id>

# 3. For linked multi-agent runs, confirm every child flow and spawn link resolved into one trace.
curl -sf http://127.0.0.1:8971/v1/traces/<trace-id>
```

When debugging malformed raw HTTP payloads, call `validateEvent` or `validateBatch` from `@atriarch-systems/tracery-core` (neither throws, and both return `{ ok: false, reason }`) or inspect the `rejected` array returned in the `POST /v1/events` response body.
