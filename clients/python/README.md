# atriarch-tracery-graph

Python SDK for sending activity events and linked flows to
[Tracery Graph](https://github.com/Atriarch-Systems/tracery-graph) (module `atriarch.tracery`), using only the standard
library. It batches `start`/`update`/`end`/`annotate` events for a flow and
its ops and ships them to a hub. §5 of the
[specification](https://github.com/Atriarch-Systems/tracery-graph/blob/main/docs/SPEC.md) has the full contract this
implements, and
[`@atriarch-systems/tracery-client`](https://github.com/Atriarch-Systems/tracery-graph/tree/main/packages/client) is the
TypeScript equivalent.

## Install

It is not on PyPI yet. Install it from a source checkout:

```sh
# From the repository root:
python -m pip install ./clients/python
```

Requires Python >=3.11. `atriarch` is a PEP 420 namespace package (there is
no `atriarch/__init__.py`), so this can be installed alongside other
`atriarch.*` distributions without conflict.

## Trace a task and its child flow

Start a local hub with `npx @atriarch-systems/tracery-hub`. Run this example
with Python, then open [the explorer](http://127.0.0.1:8971/ui/) to see both flows.

```python
import os
from atriarch.tracery import ActivityTracer, HttpTransport

tracer = ActivityTracer(
    transport=HttpTransport(
        base_url="http://127.0.0.1:8971",
        api_key=os.environ.get("TRACERY_API_KEY"),
    ),
    actor={"id": "agent:main", "kind": "agent"},
)
flow = tracer.start_flow(label="Prepare a report")
with flow.op(node="planner", name="Find sources") as task:
    child = tracer.start_flow(
        label="Search the catalog",
        actor={"id": "agent:research", "kind": "subagent"},
        link=flow.spawn_link(task),
    )
    with child.op(node="catalog", name="Search", kind="tool") as search:
        search.update(context={"matches": 3})
    child.end()
flow.end()
tracer.close()
```

## API

- `ulid()` returns a 26-character Crockford-base32 ULID, monotonic within a
  millisecond and thread-safe. It has no external dependencies.
- `ActivityTracer(*, transport, actor=None, flush_interval_ms=250, max_batch=500, max_queue=10000, clock=None)`
  uses keyword-only arguments. It owns the event queue and background flush
  timer. `.dropped` counts only local queue drops past `max_queue`. `.flush()`
  drains the queue now. `.close()` flushes, stops the timer, and closes the
  transport. Call `.close()` before exiting short-lived scripts because the
  HTTP transport uses a daemon thread.
- `tracer.start_flow(*, id=None, label=None, link=None, context=None, actor=None)`
  starts a flow and its root op (`root=True`, `node` defaults to
  `actor["id"]` or `"flow"`, `name="flow"`, `kind` defaults to
  `actor["kind"]` or `"agent"`). Returns a `Flow`.
- `flow.start(*, node, name, kind=None, label=None, parent=None, relation=None, data_from=None, context=None, tags=None)`
  uses keyword-only arguments and starts a non-root op. Unlike the TypeScript
  client (where `parent` is always explicit), omitting `parent` inherits
  `current_op` automatically when it belongs to this flow. Returns an `Op`
  with `.update()`, `.annotate()`, and
  `.end(status=None, context=None, duration_ms=None)`. `duration_ms` comes
  from the clock's monotonic reading unless you pass it. `status` defaults to
  `"success"`. `.update()` is ignored after `.end()`.
- `with flow.op(node=..., name=...) as op:` starts the op, sets
  `current_flow` and `current_op` via `contextvars`, and ends it on exit.
  Normal exit uses `status="success"`. An exception ends it with
  `status="error"` and `context={"error": type(exc).__name__}` (class name
  only, never the message), then re-raises the exception. All arguments are
  keyword-only.
- `current_flow` and `current_op` hold the active flow and op for the current
  thread or async task. Pass context to a background thread with
  `contextvars.copy_context()`. A plain `threading.Thread` without copied
  context has no implicit parent.
  ```python
  ctx = contextvars.copy_context()
  threading.Thread(target=lambda: ctx.run(worker)).start()
  ```
- `flow.spawn_link(op=None)` returns the `ActivityLink` dict for a subagent
  flow: `{"parentFlow", "parentOp", "parentNode", "trace"?}`. It defaults to
  spawning from the flow's root op. `"trace"` is included when this flow knows
  its trace id client-side (no link of its own, or an explicit `link["trace"]`).
  Otherwise the hub resolves it by walking ancestors.
- `flow.end(*, status=None, context=None)` ends the flow's root op.

### Transports

- `HttpTransport(*, base_url, api_key=None, workspace=None, retries=5, backoff_ms=200, max_queue=10000, timeout_s=10.0)`
  uses keyword-only arguments. A daemon background thread drains a bounded
  `queue.Queue` and posts batches to `{base_url}/v1/events` with
  `Authorization: Bearer` when `api_key` is set. `send()` only enqueues and
  returns immediately without raising. HTTP redirects are refused so Bearer
  keys are never replayed to another host. It retries network errors and 5xx
  responses with exponential backoff. Any 2xx response (including `207`
  partial-accept) is treated as done, and 4xx responses are dropped.
  `.dropped` counts events dropped because its own delivery queue was full.
- `MemoryTransport()` records every batch on `.batches` for tests.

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

```
python -m pip install -e "clients/python[dev]"
python -m pytest -q clients/python
```
