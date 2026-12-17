import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyGraph, reconcile } from '../dist/model.js';
import { progress, timings, repaintUntil } from '../dist/motion.js';
import { drawNode, drawLink } from '../dist/drawing.js';
import { HullCache } from '../dist/groups.js';

const root = Object.freeze({ id: 'a', label: 'Root', position: {x:0,y:0} });
const child = Object.freeze({ id:'b', label:'Worker', position:{x:300,y:0}, status:'running',
  activity:{highlighted:true, updatedAt:10} });
const spawn = {id:'ab',source:'a',target:'b',kind:'spawn'};
function live(options) {
  const motion = { ...timings(options), now:1000, exits:[] };
  const first = reconcile(emptyGraph(), [root], [], 'guided', motion);
  const graph = reconcile(first, [root,child], [spawn], 'guided', motion);
  return {graph, motion};
}
function record() {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (_, k) => (...args) => calls.push([k,...args]),
    set: (_, k,v) => { calls.push([k,v]); return true; }
  });
  return {ctx,calls};
}

test('first snapshot stays still, live additions use arrival time and survive repeated updates', () => {
  const {graph,motion} = live();
  const [a,b] = graph.nodes;
  assert.equal(a.entry, undefined);
  assert.equal(b.entry.start,1000);
  assert.equal(b.entry.dx,-18);
  assert.equal(b.x,300);
  assert.equal(progress(b.entry,1150),.5);
  assert.equal(repaintUntil(graph,[],1000),1300);
  const next = reconcile(graph,[root,{ ...child, label:'Renamed' }],[spawn],'guided',{ ...motion, now:1100 });
  assert.equal(next.nodes[1].entry.start,1000);
  assert.equal(next.links[0].entry.start,1000);
  assert.equal(next.nodes[1].fx,300);
  assert.equal(child.activity.enteredAt,undefined);
  const snapshot = reconcile(emptyGraph(),[root,child],[spawn],'guided',motion);
  assert.equal(snapshot.nodes[1].entry,undefined);
  assert.equal(snapshot.links[0].entry,undefined);
  assert.equal(repaintUntil(snapshot,[],1000),0);
});

test('transforms are paint only and a growing edge stops at its advancing arrow', () => {
  const {graph} = live();
  const {ctx,calls} = record();
  const link = graph.links[0];
  [link.source,link.target] = graph.nodes;
  drawNode(link.target,ctx,null,false,1,undefined,false,1100);
  assert.ok(calls.find(([k])=>k==='scale')[1] < 1);
  assert.equal(link.target.x,300);
  assert.ok(calls.find(([k])=>k==='globalAlpha')[1] < 1);
  drawLink(link,ctx,null,false,undefined,false,1100);
  const curve = calls.find(([k])=>k==='quadraticCurveTo');
  assert.ok(curve[3] > 74 && curve[3] < 226);
  assert.deepEqual(calls.filter(([k])=>k==='moveTo').at(-1).slice(1),curve.slice(3));
  const reduced = record();
  drawNode(link.target,reduced.ctx,null,true,1,undefined,false,1100);
  assert.ok(!reduced.calls.some(([k])=>k==='scale'));
  drawLink(link,reduced.ctx,null,true,undefined,false,1100);
  assert.equal(reduced.calls.find(([k])=>k==='quadraticCurveTo')[3],226);
});

test('completion, error and exit have finite lifetimes and a reappearing id cancels its exit', () => {
  const {graph,motion} = live();
  motion.now = 2000;
  const done = reconcile(graph,[root,{ ...child,status:'idle' }],[spawn],'guided',motion);
  assert.equal(repaintUntil(done,[],2000),2500);
  const failed = reconcile(done,[root,{ ...child,status:'error' }],[spawn],'guided',motion);
  assert.equal(repaintUntil(failed,[],2000),2400);
  const removed = reconcile(failed,[root],[],'guided',motion);
  assert.equal(removed.nodes.length,1);
  assert.equal(removed.links.length,0);
  assert.equal(repaintUntil(removed,motion.exits,2000),2300);
  reconcile(removed,[root,child],[spawn],'guided',motion);
  assert.equal(motion.exits.length,0);
});

test('animated hull expands from the existing card and hit testing sees the displayed shape', () => {
  const {graph} = live();
  const cache = new HullCache();
  const mid = cache.paintShape('g',graph.nodes,1100);
  assert.ok(mid.x1 > 97 && mid.x1 < 397);
  assert.equal(cache.shapeOf('g',graph.nodes),mid);
  assert.equal(cache.paintShape('g',graph.nodes,1300).x1,397);
});

test('zero timings disable automatic motion, explicit timestamps are honored, node updates do not schedule frames', () => {
  const {graph,motion} = live({ enterMs:0, edgeMs:0, exitMs:0 });
  assert.equal(graph.nodes[1].entry,undefined);
  assert.equal(graph.links[0].entry,undefined);
  const updated = reconcile(graph,[root,{ ...child,activity:{highlighted:true,updatedAt:1000} }],[],'guided',motion);
  assert.equal(repaintUntil(updated,[],1000),0);
  const next = reconcile(updated,[root,{id:'c',label:'C',activity:{enteredAt:950}}],[],'guided',motion);
  assert.equal(next.nodes[1].entry,undefined);
  assert.equal(repaintUntil(next,motion.exits,1000),1400);
  assert.equal(motion.exits.length,0);
});
