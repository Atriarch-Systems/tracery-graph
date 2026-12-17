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

- `ulid()` — a 26-character Crockford-base32 ULID, monotonic within a
  millisecond, thread-safe. No dependency.
- `ActivityTracer(transport, actor=None, flush_interval_ms=250, max_batch=500, max_queue=10000, clock=None)`
  — owns the event queue and a background flush timer. `.dropped` counts
  events dropped because the queue exceeded `max_queue`. `.flush()` drains
  the queue now; `.close()` flushes, stops the timer, and closes the
  transport.
- `tracer.start_flow(id=None, label=None, link=None, context=None, actor=None)`
  — starts a flow and its root op (`root=True`, `node` defaults to
  `actor["id"]` or `"flow"`, `name="flow"`, `kind` defaults to
  `actor["kind"]` or `"agent"`). Returns a `Flow`.
- `flow.start(node, name, kind=None, label=None, parent=None, relation=None, data_from=None, context=None, tags=None)`
  — starts a non-root op. If `parent` is omitted, the *current* op (see
  contextvars below) is used automatically when it belongs to this flow.
  Returns an `Op` with `.update()`, `.annotate()`, and
  `.end(status=None, context=None, duration_ms=None)` (`duration_ms` is
  computed from the clock's monotonic reading unless given; `status`
  defaults to `"success"`).
- `with flow.op(node=..., name=...) as op:` — a context manager: starts the
  op, makes it (and the flow) "current" for the block via `contextvars` (so
  nested `flow.start(...)` calls inside pick it up as an implicit parent),
  and ends it on exit — `success` normally, or `error` with
  `context={"error": exc.__class__.__name__}` (the exception's class name
  only, never its message) if the block raised. The exception always
  re-raises.
- `current_flow` / `current_op` — the `contextvars.ContextVar`s that carry
  "what's running right now" on this thread/task. Hand a background thread
  the right call-context parent with `contextvars.copy_context()`:
  ```python
  ctx = contextvars.copy_context()
  threading.Thread(target=lambda: ctx.run(worker)).start()
  ```
  A plain `threading.Thread` with no copied context starts fresh — `flow.start`
  inside it will not have an implicit parent.
- `flow.spawn_link(op=None)` — returns the `ActivityLink` dict a subagent
  flow needs to attach to this one (`{"parentFlow", "parentOp", "parentNode", "trace"?}`).
  Defaults to spawning from the flow's root op. `"trace"` is included when
  this flow can resolve its own trace id client-side (no link of its own, or
  an explicit `link["trace"]`); otherwise it's left for the hub.
- `flow.end(status=None, context=None)` — ends the flow's root op.

### Transports

- `HttpTransport(base_url, api_key, workspace=None, retries=5, backoff_ms=200, max_queue=10000)`
  — a daemon background thread drains its own bounded `queue.Queue` and
  POSTs batches to `{base_url}/v1/events` with `Authorization: Bearer` via
  `urllib.request`. `send()` only enqueues and returns immediately — it
  never blocks the caller on the actual HTTP call, and never raises.
  Retries network errors and 5xx with exponential backoff; 4xx is dropped,
  not retried. `.dropped` counts events dropped because its own delivery
  queue was full.
- `MemoryTransport()` — records every batch on `.batches`; for tests.

## Development

```
python -m pip install -e "clients/python[dev]"
python -m pytest -q clients/python
```
