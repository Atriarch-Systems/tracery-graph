/**
 * Drag performance and hit-test freshness for the canvas explorer (U11).
 *
 * Runs the real built hosted UI (`vite preview`) with the fixture trace over a mocked
 * hub WebSocket, drags a node five times in a row and asserts that
 *  - each drag grabs the node at the place the previous drag dropped it (the hit canvas is
 *    refreshed immediately, not on a throttle), and
 *  - no single long task blocks the main thread for more than 200 ms.
 * Nodes are canvas-drawn, so they are located by scanning the canvas for the card fill colour.
 */
import { test, expect, type Page } from '@playwright/test';
import { preview, type PreviewServer } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleTraceEvents } from '@atriarch-systems/tracery-core/fixtures';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const PORT = 4332;
const BASE_URL = `http://localhost:${PORT}`;
const MOCK_SESSION = { baseUrl: 'http://mock-hub.local', apiKey: 'test-key', workspace: 'default' };

const storedEvents = sampleTraceEvents.map((event, index) => ({ ...event, workspace: 'default', cursor: index + 1, receivedAt: event.ts }));
const snapshotFrame = { type: 'snapshot', cursor: storedEvents.length, events: storedEvents, truncated: false };

let server: PreviewServer;
test.beforeAll(async () => {
  server = await preview({ root: webRoot, base: '/ui/', preview: { port: PORT, strictPort: true } });
});
test.afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    const httpServer = server.httpServer;
    if (!httpServer) return resolve();
    httpServer.close((err) => (err ? reject(err) : resolve()));
  });
});

async function prime(page: Page, initial: unknown = snapshotFrame): Promise<void> {
  await page.addInitScript(
    ({ session, frame }) => {
      window.sessionStorage.setItem('atriarch-tracery-hub-session', JSON.stringify(session));
      class MockWebSocket extends EventTarget {
        static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
        readyState = 0;
        url: string;
        constructor(url: string) {
          super();
          this.url = url;
          (window as unknown as { __sendTraceryFrame: (f: unknown) => void }).__sendTraceryFrame = (next) => { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(next) })); };
          setTimeout(() => {
            this.readyState = 1;
            this.dispatchEvent(new Event('open'));
            this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
          }, 0);
        }
        send(): void {}
        close(): void { this.readyState = 3; this.dispatchEvent(new Event('close')); }
      }
      (window as unknown as { WebSocket: unknown }).WebSocket = MockWebSocket;
      // Long-task recorder (main-thread blocks).
      const tasks: number[] = [];
      (window as unknown as { __longTasks: number[] }).__longTasks = tasks;
      try {
        new PerformanceObserver((list) => { for (const e of list.getEntries()) tasks.push(e.duration); }).observe({ type: 'longtask', buffered: true });
      } catch { /* longtask unsupported */ }
    },
    { session: MOCK_SESSION, frame: initial },
  );
  await page.goto(`${BASE_URL}/ui/`);
}

type Box = { cx: number; cy: number; w: number; h: number };

/** Finds node cards on the canvas: connected blobs of the card fill colour. Page (client) coordinates. */
async function findCards(page: Page): Promise<Box[]> {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas') as HTMLCanvasElement | null;
    if (!canvas) return [];
    const rect = canvas.getBoundingClientRect();
    const probe = document.createElement('canvas');
    probe.width = canvas.width; probe.height = canvas.height;
    const pctx = probe.getContext('2d')!;
    pctx.drawImage(canvas, 0, 0);
    const { data, width, height } = pctx.getImageData(0, 0, probe.width, probe.height);
    const CELL = 8;
    const cols = Math.ceil(width / CELL), rows = Math.ceil(height / CELL);
    const hit = new Uint8Array(cols * rows);
    // Card fill (idle #161d1a / active #17251d); the canvas background is transparent.
    for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      if (data[i + 3] > 200 && data[i] >= 20 && data[i] <= 32 && data[i + 1] >= 27 && data[i + 1] <= 50 && data[i + 2] >= 24 && data[i + 2] <= 36 && data[i + 1] - data[i] >= 5) hit[Math.floor(y / CELL) * cols + Math.floor(x / CELL)] = 1;
    }
    const seen = new Uint8Array(cols * rows);
    const out: { cx: number; cy: number; w: number; h: number }[] = [];
    const scale = rect.width / width;
    for (let c = 0; c < cols * rows; c++) {
      if (!hit[c] || seen[c]) continue;
      const stack = [c]; seen[c] = 1;
      let minC = cols, maxC = 0, minR = rows, maxR = 0, n = 0;
      while (stack.length) {
        const k = stack.pop()!; n++;
        const kc = k % cols, kr = Math.floor(k / cols);
        minC = Math.min(minC, kc); maxC = Math.max(maxC, kc); minR = Math.min(minR, kr); maxR = Math.max(maxR, kr);
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = kc + dc, nr = kr + dr;
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          const nk = nr * cols + nc;
          if (hit[nk] && !seen[nk]) { seen[nk] = 1; stack.push(nk); }
        }
      }
      if (n < 6) continue;
      out.push({
        cx: rect.left + ((minC + maxC + 1) / 2) * CELL * scale, cy: rect.top + ((minR + maxR + 1) / 2) * CELL * scale,
        w: (maxC - minC + 1) * CELL * scale, h: (maxR - minR + 1) * CELL * scale,
      });
    }
    return out;
  });
}

const nearest = (boxes: Box[], x: number, y: number): Box => boxes.reduce((a, b) => (Math.hypot(a.cx - x, a.cy - y) <= Math.hypot(b.cx - x, b.cy - y) ? a : b));

test.use({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: Number(process.env.DSF ?? 2) });

test('a node can be dragged five times in a row, each grab at its new position, with no long task over 200 ms', async ({ page }) => {
  await prime(page);
  await expect(page.getByTestId('flow-picker-item').first()).toBeVisible();
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect.poll(async () => (await findCards(page)).length, { timeout: 10_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1500); // initial fit + cooldown
  const wheelBox = (await canvas.boundingBox())!;
  await page.mouse.move(wheelBox.x + wheelBox.width / 2, wheelBox.y + wheelBox.height / 2);
  for (let k = 0; k < 2; k++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(80); }
  await page.waitForTimeout(600);


  const canvasBox = (await canvas.boundingBox())!;
  const cards = await findCards(page);
  // Drag the card nearest the middle of the canvas; the others are bystanders that must stay put.
  const target = nearest(cards, canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
  const bystanders = cards.filter((c) => c !== target && Math.hypot(c.cx - target.cx, c.cy - target.cy) > 40);
  expect(bystanders.length).toBeGreaterThan(0);
  let at = { x: target.cx, y: target.cy };
  const steps = [{ dx: 260, dy: 90 }, { dx: -240, dy: 120 }, { dx: 250, dy: -150 }, { dx: -260, dy: -60 }, { dx: 240, dy: 130 }];

  // Drop and regrab straight away at the drop point, as a person does. The grab must land on the
  // node at its new position (a stale hit canvas would pan the whole graph instead).
  for (const step of steps) {
    const to = { x: at.x + step.dx, y: at.y + step.dy };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + step.dx / 2, at.y + step.dy / 2, { steps: 6 });
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    at = to;
  }
  await page.waitForTimeout(300);

  const after = await findCards(page);
  const moved = nearest(after, at.x, at.y);
  expect(Math.hypot(moved.cx - at.x, moved.cy - at.y), 'the dragged node ends where the last drag dropped it').toBeLessThan(25);
  for (const b of bystanders) {
    const same = nearest(after.filter((c) => c !== moved), b.cx, b.cy);
    expect(Math.hypot(same.cx - b.cx, same.cy - b.cy), 'bystander cards did not pan or move: every grab picked up the node').toBeLessThan(6);
  }

  const longTasks = await page.evaluate(() => (window as unknown as { __longTasks: number[] }).__longTasks);
  expect(Math.max(0, ...longTasks), `long tasks (ms): ${longTasks.join(', ')}`).toBeLessThan(200);
});

// --- a large, live graph -----------------------------------------------------------------------

const BIG_NODES = Number(process.env.BIG_NODES ?? 320);
const CPU_RATE = Number(process.env.CPU_RATE ?? 4);
const T0 = 1_700_000_000_000;
const actor = { id: 'agent:big', name: 'Big', kind: 'agent' };

/** A deterministic binary tree of ops, one node each; every fifth node is still running. */
function bigEvents(): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  let cursor = 0;
  const push = (event: Record<string, unknown>) => events.push({ v: 1, ...event, workspace: 'default', cursor: ++cursor, receivedAt: event.ts });
  for (let i = 0; i < BIG_NODES; i++) {
    const parent = i === 0 ? {} : { parentOp: `op:${Math.floor((i - 1) / 2)}`, parentNode: `node:${Math.floor((i - 1) / 2)}` };
    push({ id: `evt-${i}-s`, ts: T0 + i * 100, flow: 'flow:big', op: `op:${i}`, node: `node:${i}`, type: 'start', name: 'tool.step', kind: 'tool', label: `Step ${i}`, root: i === 0, actor, ...parent });
    if (i % 5 !== 4) push({ id: `evt-${i}-e`, ts: T0 + i * 100 + 50, flow: 'flow:big', op: `op:${i}`, node: `node:${i}`, type: 'end', name: 'tool.step', status: 'success', durationMs: 50 });
  }
  return events;
}

test('dragging nodes of a large live graph stays responsive while events stream in', async ({ page }) => {
  // The budget is absolute main-thread time, which depends on the machine: the shared CI runner renders
  // canvas in software and measured 18 s here where a desktop measures ~1.2 s (6 s or more before the
  // fix). Run it locally, or in CI with TRACERY_PERF=1 on a runner with a GPU.
  test.skip(!!process.env.CI && !process.env.TRACERY_PERF, 'absolute perf budget is machine-dependent');
  test.setTimeout(120_000);
  const events = bigEvents();
  await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
  await prime(page, { type: 'snapshot', cursor: events.length, events, truncated: false });
  await expect(page.getByTestId('flow-picker-item').first()).toBeVisible();
  const canvas = page.locator('canvas').first();
  await expect.poll(async () => (await findCards(page)).length, { timeout: 15_000 }).toBeGreaterThan(5);
  await page.waitForTimeout(2000);

  // A live delta every 250 ms: an update on a random running node, and now and then a new leaf.
  await page.evaluate(({ count, t0 }) => {
    const w = window as unknown as { __sendTraceryFrame: (f: unknown) => void; __frameGaps: number[] };
    let cursor = 100_000, next = count, i = 0;
    w.__frameGaps = [];
    let last = performance.now();
    const tick = () => { const now = performance.now(); w.__frameGaps.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    setInterval(() => {
      i++;
      const events: Record<string, unknown>[] = [];
      const running = 4 + 5 * (i % Math.floor((count - 4) / 5));
      events.push({ v: 1, id: `live-${i}-u`, ts: t0 + 1_000_000 + i * 250, flow: 'flow:big', op: `op:${running}`, node: `node:${running}`, type: 'update', name: 'tool.step', context: { i }, workspace: 'default', cursor: ++cursor, receivedAt: t0 });
      if (i % 8 === 0) {
        const n = next++;
        events.push({ v: 1, id: `live-${i}-n`, ts: t0 + 1_000_000 + i * 250, flow: 'flow:big', op: `op:${n}`, node: `node:${n}`, type: 'start', name: 'tool.step', kind: 'tool', label: `Step ${n}`, parentOp: `op:${n % count}`, parentNode: `node:${n % count}`, actor: { id: 'agent:big', name: 'Big', kind: 'agent' }, workspace: 'default', cursor: ++cursor, receivedAt: t0 });
      }
      w.__sendTraceryFrame({ type: 'events', cursor, events });
    }, 250);
  }, { count: BIG_NODES, t0: T0 });

  // Measure the interaction only, not the page load.
  await page.evaluate(() => { const w = window as unknown as { __longTasks: number[]; __frameGaps: number[] }; w.__longTasks.length = 0; w.__frameGaps.length = 0; });
  const canvasBox = (await canvas.boundingBox())!;
  const cards = await findCards(page);
  const target = nearest(cards, canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
  let at = { x: target.cx, y: target.cy };
  const steps = [{ dx: 60, dy: 30 }, { dx: -50, dy: 40 }, { dx: 40, dy: -50 }, { dx: -60, dy: -20 }, { dx: 30, dy: 40 }];
  for (const step of steps) {
    const to = { x: at.x + step.dx, y: at.y + step.dy };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + step.dx / 2, at.y + step.dy / 2, { steps: 8 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    at = to;
  }
  await page.waitForTimeout(500);

  const longTasks = await page.evaluate(() => (window as unknown as { __longTasks: number[] }).__longTasks);
  const blocked = Math.round(longTasks.reduce((a, b) => a + b, 0));
  const worst = Math.round(Math.max(0, ...longTasks));
  console.log(`drag on ${BIG_NODES} nodes at ${CPU_RATE}x CPU: ${longTasks.length} long tasks, ${blocked} ms blocked, worst ${worst} ms`);
  expect(worst, `no single long task over 200 ms (tasks: ${longTasks.map(Math.round).join(', ')})`).toBeLessThan(200);
  // Drawing hundreds of glowing cards and repainting the hit canvas on every render kept the main thread
  // busy for seconds here (6 s or more before the fix, about 1.5 s after); the budget sits between.
  expect(blocked, 'main-thread time spent in long tasks during the drags').toBeLessThan(3000);
});

// --- bounds -------------------------------------------------------------------------------------

test('the node list has a visible top edge and the Fit button frames every card inside the canvas', async ({ page }) => {
  await prime(page);
  await expect(page.getByTestId('flow-picker-item').first()).toBeVisible();
  await page.getByTestId('scope-trace').click();
  const canvas = page.locator('canvas').first();
  await expect.poll(async () => (await findCards(page)).length, { timeout: 10_000 }).toBeGreaterThan(0);

  const nodeList = page.getByTestId('node-list');
  await expect(nodeList).toBeVisible();
  const edge = await nodeList.evaluate((el) => { const s = getComputedStyle(el); return { width: s.borderTopWidth, style: s.borderTopStyle }; });
  expect(edge.style).toBe('solid');
  expect(parseFloat(edge.width)).toBeGreaterThanOrEqual(1);

  // Zoom in and pan away so cards are cut off, then ask for a fit.
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let k = 0; k < 6; k++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(60); }
  await page.getByTestId('fit-view').click();
  await page.waitForTimeout(900);

  const cards = await findCards(page);
  expect(cards.length).toBeGreaterThan(2);
  for (const card of cards) {
    expect(card.cx - card.w / 2, 'card left edge inside the canvas').toBeGreaterThan(box.x);
    expect(card.cx + card.w / 2, 'card right edge inside the canvas').toBeLessThan(box.x + box.width);
    expect(card.cy - card.h / 2, 'card top edge inside the canvas').toBeGreaterThan(box.y);
    expect(card.cy + card.h / 2, 'card bottom edge inside the canvas').toBeLessThan(box.y + box.height);
  }
});

// Short chains zoom in far past 1, where a padding sized in graph units hides the outer cards.
for (const width of [1280, 2560]) for (const count of [2, 3, 6]) {
  test(`Fit keeps every card of a ${count}-node chain inside the canvas at ${width}px wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const events: Record<string, unknown>[] = [];
    let cursor = 0;
    const push = (e: Record<string, unknown>) => events.push({ v: 1, ...e, workspace: 'default', cursor: ++cursor, receivedAt: e.ts });
    for (let i = 0; i < count; i++) {
      const parent = i === 0 ? {} : { parentOp: `op:${i - 1}`, parentNode: `node:${i - 1}` };
      push({ id: `c-${i}-s`, ts: T0 + i * 100, flow: 'flow:chain', op: `op:${i}`, node: `node:${i}`, type: 'start', name: 'tool.step', kind: 'tool', label: `Step ${i}`, root: i === 0, actor, ...parent });
      push({ id: `c-${i}-e`, ts: T0 + i * 100 + 50, flow: 'flow:chain', op: `op:${i}`, node: `node:${i}`, type: 'end', name: 'tool.step', status: 'success', durationMs: 50 });
    }
    await prime(page, { type: 'snapshot', cursor: events.length, events, truncated: false });
    await expect(page.getByTestId('flow-picker-item').first()).toBeVisible();
    const canvas = page.locator('canvas').first();
    await expect.poll(async () => (await findCards(page)).length, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.getByTestId('fit-view').click();
    await page.waitForTimeout(1200);
    const box = (await canvas.boundingBox())!;
    const cards = await findCards(page);
    // The pixel scan can split one card into several blobs where its label crosses it at high zoom, so
    // count at least one blob per card; every blob must still sit inside the canvas.
    expect(cards.length).toBeGreaterThanOrEqual(count);
    for (const card of cards) {
      expect(card.cx - card.w / 2, 'card left edge inside the canvas').toBeGreaterThan(box.x + 4);
      expect(card.cx + card.w / 2, 'card right edge inside the canvas').toBeLessThan(box.x + box.width - 4);
      expect(card.cy - card.h / 2, 'card top edge inside the canvas').toBeGreaterThan(box.y + 4);
      expect(card.cy + card.h / 2, 'card bottom edge inside the canvas').toBeLessThan(box.y + box.height - 4);
    }
  });
}

test('measure settled, streaming and idle canvas work', async ({ page }) => {
  test.skip(!process.env.TRACERY_BENCH, 'opt-in performance comparison');
  test.setTimeout(60_000);
  const session = await page.context().newCDPSession(page);
  await session.send('Performance.enable');
  await page.addInitScript(() => {
    const counts = { frames: 0, labels: 0, curves: 0 };
    Object.assign(window, { counts });
    const proto = CanvasRenderingContext2D.prototype;
    for (const [method, counter] of [['clearRect','frames'],['fillText','labels'],['quadraticCurveTo','curves']] as const) {
      const original = proto[method];
      Object.assign(proto, { [method]: function (this: CanvasRenderingContext2D, ...args: unknown[]) {
        if (this.canvas.isConnected) counts[counter]++;
        return Reflect.apply(original, this, args);
      } });
    }
  });
  const events = bigEvents();
  await prime(page, { type: 'snapshot', cursor: events.length, events, truncated: false });
  await expect(page.locator('canvas').first()).toBeVisible();
  await page.waitForTimeout(2200);
  const taskTime = async () => (await session.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration')!.value;
  for (const phase of ['settled', 'streaming', 'idle', 'arrivals']) {
    await page.evaluate(({phase, count, t0, root}) => {
      const w = window as unknown as { counts: Record<string, number>; __sendTraceryFrame: (f: unknown) => void; timer: number };
      if (phase === 'settled') return;
      clearInterval(w.timer);
      if (phase === 'arrivals') {
        let id = 300000;
        w.timer = window.setInterval(() => {
          const cursor = ++id;
          w.__sendTraceryFrame({ type:'events', cursor, events:[{
            ...root, cursor, id:'live-'+id, node:'node:'+id, op:'op:'+id,
            ts:t0+id, root:false, parentOp:root.op, parentNode:root.node,
          }] });
        }, 250);
        return;
      }
      let cursor = phase === 'idle' ? 200000 : 100000;
      const send = (indices: number[]) => w.__sendTraceryFrame({type:'events',events:indices.map(i => ({
        v:1,id:'change-'+(++cursor),ts:t0+cursor,flow:'flow:big',op:'op:'+i,node:'node:'+i,
        type:phase==='idle'?'end':'update',...(phase==='idle'?{status:'success'}:{}),
        context:{cursor},workspace:'default',cursor,receivedAt:t0
      })),cursor});
      if (phase === 'idle') send(Array.from({length:Math.floor(count/5)},(_,i)=>i*5+4));
      else w.timer = window.setInterval(()=>send([4]),250);
    }, {phase, count:BIG_NODES,t0:T0,root:events[0]!});
    await page.waitForTimeout(1500);
    await page.evaluate(() => Object.assign((window as unknown as { counts: object }).counts, {frames:0,labels:0,curves:0}));
    const start = await taskTime();
    await page.waitForTimeout(3000);
    const busyMs = Math.round(1000*((await taskTime())-start));
    const counts = await page.evaluate(() => (window as unknown as { counts: object }).counts);
    console.log('canvas',phase,JSON.stringify({busyMs,...counts}));
  }
});

for (const reduced of [false, true]) {
  test(`live additions settle without repainting the base graph (reduced motion: ${reduced})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const root = bigEvents()[0]!;
    await prime(page, { type:'snapshot', cursor:1, events:[root], truncated:false });
    await expect(page.locator('canvas').first()).toBeVisible();
    await page.waitForTimeout(1500); // first camera fit
    await page.evaluate((parent) => {
      const samples: number[] = [];
      const proto = CanvasRenderingContext2D.prototype;
      const text = proto.fillText;
      proto.fillText = function(label, ...args) {
        if (label === 'Arrival') samples.push(this.globalAlpha);
        return text.call(this, label, ...args);
      };
      Object.assign(window, { samples });
      const w = window as unknown as { __sendTraceryFrame: (frame: unknown) => void };
      w.__sendTraceryFrame({ type:'events', cursor:2, events:[{
        ...parent, cursor:2, id:'live-arrival', root:false, node:'new', op:'new',
        label:'Arrival', parentOp:parent.op, parentNode:parent.node,
      }] });
    }, root);
    const samples = () => page.evaluate(() => (window as unknown as { samples: number[] }).samples);
    await expect.poll(async () => (await samples()).at(-1)).toBe(1);
    const alphas = await samples();
    if (reduced) expect(alphas.every(a => a === 1)).toBe(true);
    else expect(alphas.some(a => a < 1)).toBe(true);
    await page.waitForTimeout(900);
    const settled = (await samples()).length;
    await page.waitForTimeout(350);
    expect((await samples()).length).toBe(settled);
    const layer = page.locator('canvas[aria-hidden="true"]');
    await expect(layer).toHaveCount(reduced ? 0 : 1);
    if (!reduced) {
      await expect.poll(() => layer.evaluate(el => (el as HTMLCanvasElement).width)).toBeGreaterThan(0);
    }
  });
}
