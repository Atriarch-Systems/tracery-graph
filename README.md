# Tracery Graph

[![CI status](https://github.com/Atriarch-Systems/tracery-graph/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/Atriarch-Systems/tracery-graph/actions/workflows/ci.yaml)
[![npm hub](https://img.shields.io/npm/v/%40atriarch-systems%2Ftracery-hub?label=tracery-hub)](https://www.npmjs.com/package/@atriarch-systems/tracery-hub)
[![npm client](https://img.shields.io/npm/v/%40atriarch-systems%2Ftracery-client?label=tracery-client)](https://www.npmjs.com/package/@atriarch-systems/tracery-client)
[![npm visualizer](https://img.shields.io/npm/v/%40atriarch-systems%2Ftracery-visualizer?label=tracery-visualizer)](https://www.npmjs.com/package/@atriarch-systems/tracery-visualizer)
[![Docker Hub](https://img.shields.io/docker/v/atriarchsystems/tracery-hub?sort=semver&label=docker)](https://hub.docker.com/r/atriarchsystems/tracery-hub)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

[Live demo](https://atriarch.systems/demos/tracery/) |
[Product page](https://atriarch.systems/apps/tracery/) |
[npm packages](#packages) |
[Docker Hub](https://hub.docker.com/r/atriarchsystems/tracery-hub) |
[Agent integration guide](docs/AGENTS.md)

Agent logs flatten tool calls and subagent runs into text. Tracery Graph turns those runs into live, inspectable call graphs. Your code sends four event types (`start`, `update`, `end`, `annotate`), and Tracery Graph builds flows, per-node operation histories, and linked multi-agent traces that update while work runs.

<p align="center">
  <img src="docs/images/hero.gif" alt="Tracery Graph drawing a live trace: an orchestrator plans and searches, spawns two subagents (one succeeds, one errors), while a guard check and a human approval run concurrently" width="900">
</p>

<p align="center">
  <em>An orchestrator plans, searches, and spawns two subagents while a guard check and a human approval run alongside them. One subagent succeeds and one returns an error. Captured live from the hosted UI. See <a href="docs/DEMOS.md">docs/DEMOS.md</a> or try the <a href="https://atriarch.systems/demos/tracery/">interactive browser demo</a>.</em>
</p>

## Why Tracery Graph

- **Four event types build the whole graph.** Producers send `start`, `update`, `end`, and `annotate` events. Tracery Graph derives nodes, directed edges, call counts, and statuses without a separate schema registration step.
- **Subagent flows stay attached to one trace.** When one flow spawns another, the child passes a link from `flow.spawnLink(op)` on its root `start` event. Every linked flow renders in one trace graph, even across separate processes or when the parent arrives after the child.
- **Zero-config local hub, self-hosted at any scale.** Run `npx @atriarch-systems/tracery-hub` for a local loopback server with an in-memory store and no API key. Switch to SQLite or Postgres with API keys when a team or cluster shares the hub.
- **Context stays bounded and redacted on share links.** Event `context` is optional and capped by size and nesting depth. Share links (`/s/<token>`) hide context values by default and show only key names and byte size.
- **Use only the piece you need.** Run the standalone hub, embed the React explorer in-process with no server, draw your own nodes with the standalone canvas component, emit from TypeScript, Python, or HTTP, or stream Claude Code sessions with the plugin.

Using an AI coding agent to wire Tracery Graph into your project? Point it at [docs/AGENTS.md](docs/AGENTS.md) (or [llms.txt](llms.txt)).

## Choose your path

| Goal | What to use | Start here |
|---|---|---|
| Try Tracery Graph with no install | Interactive browser demo | [atriarch.systems/demos/tracery](https://atriarch.systems/demos/tracery/) |
| Watch a live Claude Code session | Hub + Claude Code plugin | [Claude Code plugin](#claude-code-plugin) |
| Trace your TypeScript, Python, or HTTP agents | Hub + emitter SDK | [Quick start](#quick-start) and [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) |
| Embed the explorer inside your React app | `@atriarch-systems/tracery-react` + `tracery-core` | [packages/react/README.md](packages/react/README.md) |
| Draw your own live graph in React (no Tracery contract) | `@atriarch-systems/tracery-visualizer` | [packages/visualizer/README.md](packages/visualizer/README.md) |
| Integrate Tracery Graph with a coding agent | Single-file integration spec and gotchas | [docs/AGENTS.md](docs/AGENTS.md) |

## Install

Node.js 22.13 or later is required for the npm packages and hub (`node:sqlite`).

```sh
npx @atriarch-systems/tracery-hub                                          # run the self-hosted hub and UI
npm install @atriarch-systems/tracery-client                               # TypeScript emitter SDK and hub read client
npm install @atriarch-systems/tracery-react @atriarch-systems/tracery-core # embed ActivityExplorer in React
npm install @atriarch-systems/tracery-visualizer                           # standalone React graph canvas
docker pull atriarchsystems/tracery-hub:0.1.7                              # hardened container image
```

The Python emitter SDK (`atriarch-tracery-graph`, Python 3.11 or later, standard library only) is not on PyPI yet. Install it from a checkout:

```sh
git clone https://github.com/Atriarch-Systems/tracery-graph.git
python -m pip install ./tracery-graph/clients/python
```

## Quick start

1. Start a local hub. With no environment variables, it binds `127.0.0.1:8971`, keeps events in memory, uses the `default` workspace, and requires no API key.

```sh
npx @atriarch-systems/tracery-hub
```

Node 22 prints an `ExperimentalWarning` for `node:sqlite` at startup. It does not affect the default memory store.

2. In a second terminal, install the TypeScript client, save `trace-demo.mjs`, and run it.

```sh
npm install @atriarch-systems/tracery-client
```

```js
import { ActivityTracer, HubClient, httpTransport } from '@atriarch-systems/tracery-client';

const baseUrl = 'http://127.0.0.1:8971';
const tracer = new ActivityTracer({
	transport: httpTransport({ baseUrl }),
	actor: { id: 'agent:main', kind: 'agent' },
});

const flow = tracer.startFlow({ label: 'Plan a trip' });
const plan = flow.start({ node: 'llm:main', name: 'llm.call', kind: 'llm', parent: flow.rootOp });
plan.end({ context: { tokens: 812 } });

const sub = tracer.startFlow({
	label: 'Book hotel',
	link: flow.spawnLink(plan),
	actor: { id: 'agent:main/sub:hotel', kind: 'subagent' },
});
sub.start({ node: 'tool:search', name: 'tool.call', kind: 'tool', parent: sub.rootOp }).end();
sub.end();
flow.end();
await tracer.close();

const trace = await new HubClient({ baseUrl }).getTrace(flow.id);
console.log('Flows in trace:', trace.flows.map((f) => `${f.label} (${f.status})`));
console.log('Open UI:', `${baseUrl}/ui/traces/${trace.root}`);
```

```sh
node trace-demo.mjs
```

You should see both flows printed under one trace id and a deep link to the hosted UI. Open `http://127.0.0.1:8971/ui/` (or the printed trace URL) and switch to **Whole trace** (key `3`) to inspect both flows and the spawn edge connecting `llm:main` to `agent:main/sub:hotel`.

Pass `parent` explicitly on every op in TypeScript (`parent: flow.rootOp` or another `Op`). Without `parent`, the op lands on its node without a call edge. Call `await tracer.close()` before a short-lived script exits so buffered events flush.

For Python, raw HTTP (`curl`), Docker Compose with API keys, and embedded React examples, see [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md).

## Packages

All published JavaScript packages live under the `@atriarch-systems` scope on npm and are licensed under Apache-2.0.

| Package | Registry | Version | Role | Guide |
|---|---|---|---|---|
| `@atriarch-systems/tracery-hub` | [npm](https://www.npmjs.com/package/@atriarch-systems/tracery-hub) / [Docker Hub](https://hub.docker.com/r/atriarchsystems/tracery-hub) | 0.1.7 | Self-hosted server, stores (`memory`, `sqlite`, `postgres`), live WebSocket feed, sharing, and hosted web UI | [apps/hub/README.md](apps/hub/README.md) |
| `@atriarch-systems/tracery-client` | [npm](https://www.npmjs.com/package/@atriarch-systems/tracery-client) | 0.1.7 | TypeScript batched emitter SDK (`ActivityTracer`), `HubClient`, and `ShareClient` | [packages/client/README.md](packages/client/README.md) |
| `@atriarch-systems/tracery-react` | [npm](https://www.npmjs.com/package/@atriarch-systems/tracery-react) | 0.1.7 | Embeddable `ActivityExplorer` component, `useHubSource`, `useJournalSource`, `useShareSource`, and theme presets | [packages/react/README.md](packages/react/README.md) |
| `@atriarch-systems/tracery-core` | [npm](https://www.npmjs.com/package/@atriarch-systems/tracery-core) | 0.1.7 | Framework-free wire contract, validator, `Journal`, flow and trace reducers, projection, and fixtures | [packages/core/README.md](packages/core/README.md) |
| `@atriarch-systems/tracery-visualizer` | [npm](https://www.npmjs.com/package/@atriarch-systems/tracery-visualizer) | 0.5.0 | Standalone React canvas component (`ActivityGraph`) with guided branch layout, group hulls, dragging, and theming | [packages/visualizer/README.md](packages/visualizer/README.md) |
| `atriarch-tracery-graph` | Source checkout (PyPI pending) | 0.1.0 | Stdlib-only Python emitter SDK (`atriarch.tracery`) with `contextvars` parent propagation | [clients/python/README.md](clients/python/README.md) |
| `tracery-graph` | Claude Code marketplace | 0.1.0 | Claude Code hook plugin that streams sessions, tool calls, and subagents to a hub | [plugins/claude-code/README.md](plugins/claude-code/README.md) |

## Event model at a glance

Tracery Graph organizes activity into five levels:

- **Workspace.** An isolated partition on the hub. Local mode uses `default`.
- **Trace.** A tree of flows connected by `link` on each child flow's root `start`.
- **Flow.** One run of work that produces one graph (a request, job, or session).
- **Node.** A reusable component inside a flow (`llm:main`, `tool:search`). Repeated calls accumulate in that node's history.
- **Op.** One call instance inside a flow. Its `start`, `update`, `end`, and `annotate` events share one op id.

For the full wire schema, ordering rules, limits, and redaction semantics, see [docs/SPEC.md](docs/SPEC.md) and [docs/AGENTS.md](docs/AGENTS.md).

## Claude Code plugin

Stream any Claude Code session (tool calls and spawned subagents) to a running hub:

```text
/plugin marketplace add Atriarch-Systems/tracery-graph
/plugin install tracery-graph@atriarch-systems
```

Start a local hub (`npx @atriarch-systems/tracery-hub`), then run Claude Code with `TRACERY_HUB_URL=http://127.0.0.1:8971` (or answer the plugin setup prompt). Ask Claude for the activity link or run `/tracery-graph:activity` to open the session graph. Prompts, full Bash commands, file contents, and tool outputs are redacted by default. See [plugins/claude-code/README.md](plugins/claude-code/README.md) and [docs/CLAUDE-CODE-PLUGIN.md](docs/CLAUDE-CODE-PLUGIN.md).

## Deploy

The container image (`atriarchsystems/tracery-hub:0.1.7`, multi-platform `linux/amd64` and `linux/arm64`) is built `FROM scratch` with Node 22 and no shell. Because it binds `0.0.0.0`, it requires either `TRACERY_API_KEYS` or an explicit `TRACERY_AUTH=none` opt-out.

Local trial on loopback:

```sh
docker run --rm -p 127.0.0.1:8971:8971 -e TRACERY_AUTH=none atriarchsystems/tracery-hub:0.1.7
```

Persistent SQLite deployment with API keys and a locked-down container:

```sh
docker run -d --name tracery-hub -p 8971:8971 \
	--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
	-e TRACERY_STORE=sqlite -v tracery-data:/data \
	-e TRACERY_API_KEYS='[{"id":"me","key":"CHANGE_ME","workspace":"default","roles":["ingest","read","admin"]}]' \
	atriarchsystems/tracery-hub:0.1.7
```

For environment variables, auth modes, the HTTP and WebSocket API, Postgres multi-replica setup, retention and size limits, Docker Compose, and Kubernetes manifests or Helm (`apps/hub/helm`), see [apps/hub/README.md](apps/hub/README.md).

## Development

Build and test from a source checkout (Node.js 22.13 or later):

```sh
git clone https://github.com/Atriarch-Systems/tracery-graph.git
cd tracery-graph
npm ci
npm run build
npm test
npm run test:plugin
```

Python client tests (Python 3.11 or later):

```sh
python -m pip install -e "clients/python[dev]"
python -m pytest -q clients/python
```

Run `npx playwright install chromium` once before browser tests, `npm run demo` to exercise TypeScript and Python producers against a running hub, and `npm run publish:check` to pack and test the npm tarballs in a fresh consumer. See [CONTRIBUTING.md](CONTRIBUTING.md), [CLAUDE.md](CLAUDE.md), and [SECURITY.md](SECURITY.md).

## Licensing

Tracery Graph's original code is licensed under the [Apache License 2.0](LICENSE). Every package in this repository runs without a license key or feature flag. Third-party dependencies keep their own licenses. See [docs/LICENSING.md](docs/LICENSING.md) and [NOTICE](NOTICE).

## Tracery Cloud

Managed hosting and private enterprise extensions (SSO, audit logs, and RBAC scopes) are separate from this open-source release and attach through the hub's `HubExtensions` seam. Contact [Atriarch Systems](https://atriarch.systems) for availability and terms. See [docs/CLOUD.md](docs/CLOUD.md).

## Support

Tracery Graph is free and open source. If it saves you time, [buy me a coffee](https://ko-fi.com/demonslyr).

[![ko-fi](https://img.shields.io/badge/Ko--fi-Buy%20me%20a%20coffee-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/demonslyr)

## Further reading

- **[docs/AGENTS.md](docs/AGENTS.md).** Integration reference, copy-paste recipes, and gotchas for coding agents.
- **[docs/GETTING-STARTED.md](docs/GETTING-STARTED.md).** End-to-end walkthrough for the hub, TypeScript, Python, raw HTTP, React embedding, and the Claude Code plugin.
- **[apps/hub/README.md](apps/hub/README.md).** Hub environment variables, auth modes, HTTP and WebSocket API, storage, behavior and limits, Docker, Kubernetes, and extensions.
- **[docs/SPEC.md](docs/SPEC.md).** Wire contract, reducer rules, visualizer projection, SDK contract, and acceptance tests.
- **[docs/SHARING.md](docs/SHARING.md).** Public share links, redaction, expiry, rate limits, PNG capture, and offline HTML export.
- **[docs/CLAUDE-CODE-PLUGIN.md](docs/CLAUDE-CODE-PLUGIN.md).** Hook mapping, redaction contract, subagent correlation, and troubleshooting.
- **[docs/DEMOS.md](docs/DEMOS.md).** Runnable demos and screenshots for every mode.
- **[docs/PUBLISHING.md](docs/PUBLISHING.md).** Release procedures for npm, Docker Hub, GitHub, and PyPI.
- **[docs/VALIDATION.md](docs/VALIDATION.md) and [docs/CLEAN-MACHINE-TEST.md](docs/CLEAN-MACHINE-TEST.md).** Release verification checklists.
- **[docs/HARDENING.md](docs/HARDENING.md).** Security review findings and fixes.
- **[docs/CLOUD.md](docs/CLOUD.md).** Tracery Cloud and the `HubExtensions` seam.
- **[CLAUDE.md](CLAUDE.md).** Repository layout and conventions for contributors working inside this repo.
