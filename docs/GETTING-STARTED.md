# Getting started

This walkthrough covers running the hub (locally, in Docker Compose, or on Kubernetes), sending events from TypeScript, Python, and raw HTTP, embedding the React explorer, and connecting the Claude Code plugin.

If you are using a coding agent to integrate Tracery Graph into an existing codebase, read [docs/AGENTS.md](AGENTS.md). For the full wire contract and reducer rules, see [docs/SPEC.md](SPEC.md). For managed hosting and enterprise extensions, see [docs/CLOUD.md](CLOUD.md).

All JavaScript packages are published under `@atriarch-systems` on [npm](../README.md#packages) and require Node.js 22.13 or later. The container image is published on [Docker Hub](https://hub.docker.com/r/atriarchsystems/tracery-hub). The Python client (`atriarch-tracery-graph`) is not on PyPI yet and installs from a source checkout.

## 1. Run the hub

### Run locally with npx (no Docker, no API key)

```sh
npx @atriarch-systems/tracery-hub
```

Or run the same server from a built source checkout:

```sh
git clone --branch v0.1.7 https://github.com/Atriarch-Systems/tracery-graph.git
cd tracery-graph
npm ci
npm run build
node apps/hub/bin/hub.mjs
```

The hub listens on `127.0.0.1:8971`, stores events in memory, and serves the explorer at `http://127.0.0.1:8971/ui/`. On loopback with no keys configured, it runs in local mode ([apps/hub/README.md](../apps/hub/README.md#auth-mode)) with one `default` workspace and no API key.

### Run in Docker

The container binds `0.0.0.0`, so it requires either `TRACERY_API_KEYS` or an explicit `TRACERY_AUTH=none` opt-out.

For a local loopback trial:

```sh
docker run --rm -p 127.0.0.1:8971:8971 -e TRACERY_AUTH=none atriarchsystems/tracery-hub:0.1.7
```

For network access with configured keys and a locked-down container:

```sh
docker run --rm -p 8971:8971 \
	--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
	-e TRACERY_API_KEYS='[{"id":"me","key":"CHANGE_ME","workspace":"default","roles":["ingest","read","admin"]}]' \
	atriarchsystems/tracery-hub:0.1.7
```

Keep `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges` on every hub container. The hub runs as uid/gid `10001`, writes only to `/data` and `/tmp`, and needs no Linux capabilities.

To build the image from a checkout, run this from the repository root:

```sh
docker build -f apps/hub/Dockerfile -t atriarchsystems/tracery-hub:dev .
```

### Run with Docker Compose (SQLite and a keys file)

`apps/hub/docker-compose.yaml` starts the hub with `TRACERY_STORE=sqlite` on the `tracery-data` volume and mounts a read-only keys file:

```sh
# From the repository root:
docker compose -f apps/hub/docker-compose.yaml up --build
```

Before exposing this beyond your laptop, copy `apps/hub/keys.example.json` to `apps/hub/keys.json`, replace the placeholder secrets, point the volume mount at `keys.json`, and keep `keys.json` out of version control:

```sh
cp apps/hub/keys.example.json apps/hub/keys.json
```

```json
[
	{ "id": "app", "key": "s3cr3t-ingest-key", "workspace": "demo", "roles": ["ingest", "read"] },
	{ "id": "explorer", "key": "s3cr3t-read-key", "workspace": "demo", "roles": ["read"] },
	{ "id": "operator", "key": "s3cr3t-operator-key", "workspace": "*", "roles": ["ingest", "read", "admin"] }
]
```

Each key is bound to one `workspace` and grants roles from `ingest`, `read`, and `admin`. A key with `workspace: "*"` is an operator key. It must include `admin` and must pass a workspace explicitly on every request except `GET /v1/workspaces`.

### Run on Kubernetes

Use the plain manifests in `apps/hub/k8s/` or the Helm chart in [apps/hub/helm/](../apps/hub/helm/README.md). Both default to SQLite on a PVC with one replica and a locked-down `securityContext`. Switch to `TRACERY_STORE=postgres` before raising replicas above 1. See [apps/hub/README.md](../apps/hub/README.md#kubernetes) for the full `securityContext` manifest and configuration details.

### Verify the hub is running

```sh
curl -s http://127.0.0.1:8971/healthz
curl -s http://127.0.0.1:8971/v1/info
```

`/healthz` returns `{"status":"ok"}`. `/v1/info` returns the hub version, edition, and auth mode (`"auth": "none"` and `"workspace": "default"` in local mode). Open `http://127.0.0.1:8971/ui/` in a browser to see the hosted explorer.

## 2. Emit events

### TypeScript

Install [@atriarch-systems/tracery-client](https://www.npmjs.com/package/@atriarch-systems/tracery-client):

```sh
npm install @atriarch-systems/tracery-client
```

Save this as `trace.mjs`, start a local hub with `npx @atriarch-systems/tracery-hub`, and run `node trace.mjs`:

```js
import { ActivityTracer, httpTransport } from '@atriarch-systems/tracery-client';

const tracer = new ActivityTracer({
	transport: httpTransport({
		baseUrl: 'http://127.0.0.1:8971',
		apiKey: process.env.TRACERY_API_KEY || undefined,
	}),
	actor: { id: 'agent:main', kind: 'agent' },
});

const flow = tracer.startFlow({ label: 'Prepare a report' });
const task = flow.start({ node: 'planner', name: 'Find sources', kind: 'llm', parent: flow.rootOp });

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

Open `http://127.0.0.1:8971/ui/`, select **Prepare a report**, and press `3` for **Whole trace**. You will see `agent:main` connected to `planner`, a spawn edge from `planner` to `agent:research`, and `agent:research` connected to `catalog`.

Always pass `parent` explicitly in TypeScript (`parent: flow.rootOp` or another `Op`). For a worker in another process, serialize the object returned by `flow.spawnLink(task)` as JSON and pass it as `link` on the child's `startFlow` call. Against a hub with API keys, set `TRACERY_API_KEY` to a key with the `ingest` role. Full SDK reference: [packages/client/README.md](../packages/client/README.md).

### Python

Install the Python client from a source checkout (Python 3.11 or later, standard library only):

```sh
git clone https://github.com/Atriarch-Systems/tracery-graph.git
python -m pip install ./tracery-graph/clients/python
```

Save this as `trace_demo.py` and run `python trace_demo.py`:

```python
import os
from atriarch.tracery import ActivityTracer, HttpTransport

tracer = ActivityTracer(
	transport=HttpTransport(
		base_url="http://127.0.0.1:8971",
		api_key=os.environ.get("TRACERY_API_KEY") or None,
	),
	actor={"id": "agent:main", "kind": "agent"},
)

flow = tracer.start_flow(label="Prepare a report")
with flow.op(node="planner", name="Find sources", kind="llm", parent=flow.root_op) as task:
	child = tracer.start_flow(
		label="Search the catalog",
		actor={"id": "agent:research", "kind": "subagent"},
		link=flow.spawn_link(task),
	)
	with child.op(node="catalog", name="Search", kind="tool", parent=child.root_op) as search:
		search.update(context={"matches": 3})
	child.end()

flow.end()
tracer.close()
```

Inside a `with flow.op(...)` block, Python stores the active op in a `contextvars.ContextVar`. Nested `flow.start(...)` or `flow.op(...)` calls on the same flow inherit that parent automatically, and any unhandled exception marks the op `error` with the exception class name. The first op inside a flow still requires `parent=flow.root_op`. Full API: [clients/python/README.md](../clients/python/README.md).

### Raw HTTP (`curl`)

Any language can send an `ActivityBatch` to `POST /v1/events`. `ts` is epoch milliseconds:

```sh
NOW=$(date +%s000)
cat > batch.json <<EOF
{"v":1,"events":[
	{"v":1,"id":"e1","ts":$NOW,"flow":"demo-1","op":"root","node":"agent:demo","type":"start","name":"flow","kind":"agent","label":"Demo run","root":true},
	{"v":1,"id":"e2","ts":$((NOW+100)),"flow":"demo-1","op":"search-1","node":"tool:search","type":"start","name":"tool.call","kind":"tool","parentOp":"root","parentNode":"agent:demo"},
	{"v":1,"id":"e3","ts":$((NOW+650)),"flow":"demo-1","op":"search-1","node":"tool:search","type":"end","name":"tool.call","status":"success","durationMs":550,"context":{"hits":7}},
	{"v":1,"id":"e4","ts":$((NOW+700)),"flow":"demo-1","op":"root","node":"agent:demo","type":"end","name":"flow","status":"success","durationMs":700}
]}
EOF

curl -s -X POST http://127.0.0.1:8971/v1/events -H "content-type: application/json" -d @batch.json
curl -s -X POST http://127.0.0.1:8971/v1/events -H "content-type: application/json" -d @batch.json
curl -s http://127.0.0.1:8971/v1/flows/demo-1
```

The first POST returns `{"accepted":4,"duplicates":0,"rejected":[],"cursor":4}`. The second POST returns `{"accepted":0,"duplicates":4,"rejected":[],"cursor":4}` because event `id` is the deduplication key. Open `http://127.0.0.1:8971/ui/flows/demo-1` to inspect the flow.

## 3. Embed the explorer in React

Install [@atriarch-systems/tracery-react](https://www.npmjs.com/package/@atriarch-systems/tracery-react):

```sh
npm install @atriarch-systems/tracery-react
```

When a browser app runs on another origin (for example `http://localhost:5173`), list that exact origin in `TRACERY_ALLOWED_ORIGINS` when starting the hub:

```sh
TRACERY_ALLOWED_ORIGINS=http://localhost:5173 npx @atriarch-systems/tracery-hub
```

```tsx
import { ActivityExplorer, useHubSource } from '@atriarch-systems/tracery-react';

export function ActivityPage() {
	const source = useHubSource({
		baseUrl: 'http://127.0.0.1:8971',
		workspace: 'default',
		// Omit apiKey for a local hub. Pass a read-role key when keys are configured.
	});

	return (
		<div style={{ height: '100vh' }}>
			<ActivityExplorer source={source} />
		</div>
	);
}
```

`useHubSource` subscribes over `WS /v1/live`, reconnects with backoff, and falls back to HTTP polling after two consecutive socket failures. Pass `flow` or `trace` to scope the source to one flow or trace. Give the wrapping container an explicit height so the canvas does not collapse to zero.

To embed `ActivityExplorer` with no hub at all using an in-process `Journal` and `useJournalSource`, see [packages/react/README.md](../packages/react/README.md).

## 4. Connect the Claude Code plugin

Stream a Claude Code session (tool calls and spawned subagents) to a local hub with no API key:

```sh
npx @atriarch-systems/tracery-hub
```

Inside Claude Code, add the marketplace and install the plugin:

```text
/plugin marketplace add Atriarch-Systems/tracery-graph
/plugin install tracery-graph@atriarch-systems
```

Start a session pointed at the hub:

```sh
TRACERY_HUB_URL=http://127.0.0.1:8971 claude
```

From a local checkout, `claude --plugin-dir ./plugins/claude-code` loads the plugin without installing it.

| Env var | Required | Default |
|---|---|---|
| `TRACERY_HUB_URL` | yes | `http://127.0.0.1:8971` |
| `TRACERY_API_KEY` | no (only for hubs with `TRACERY_API_KEYS`, needs `ingest` role) | empty |
| `TRACERY_WORKSPACE` | no | `default` |
| `TRACERY_INCLUDE_PROMPTS` | no | `false` |

When `TRACERY_HUB_URL` is unset, every hook exits 0 as a silent no-op. Ask Claude for the activity link or run `/tracery-graph:activity` to print the current flow's URL. For the full hook mapping, redaction rules, and troubleshooting, see [docs/CLAUDE-CODE-PLUGIN.md](CLAUDE-CODE-PLUGIN.md).

## Next steps

- **[docs/AGENTS.md](AGENTS.md).** Dense integration reference and gotchas checklist for coding agents.
- **[apps/hub/README.md](../apps/hub/README.md).** Complete hub environment variables, HTTP and WebSocket API, storage, behavior and limits, Docker, and Kubernetes reference.
- **[docs/SPEC.md](SPEC.md).** Wire contract, reducer rules, visualizer projection, and acceptance tests.
- **[docs/SHARING.md](SHARING.md).** Public share links, default redaction, PNG capture, and offline HTML exports.
- **`node scripts/demo.mjs`** (from a checkout). Runs a parent flow spawning one TypeScript child and one Python child against a running hub and verifies the full trace.
