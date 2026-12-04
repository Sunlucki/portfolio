// npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPace } from '../src/three/pace.ts';

// A screen at `hz` showing a scene whose frame costs `cost(dpr)` ms: frames come in whole refreshes.
function play(pace: ReturnType<typeof createPace>, seconds: number, cost: (dpr: number) => number, hz = 60) {
  const refresh = 1000 / hz;
  const changes: number[] = [];
  for (let t = 0; t < seconds * 1000; ) {
    const ms = Math.max(1, Math.ceil(cost(pace.dpr) / refresh - 1e-9)) * refresh;
    const next = pace.frame(ms);
    if (next !== undefined) changes.push(next);
    t += ms;
  }
  return changes;
}

test('a scene at the screen’s rate is left alone', () => {
  const pace = createPace(1.5);
  assert.deepEqual(play(pace, 30, () => 9), []);
  assert.equal(pace.dpr, 1.5);
});

test('one long frame is not slowness', () => {
  const pace = createPace(1.5);
  let n = 0;
  assert.deepEqual(play(pace, 30, () => (n++ % 50 === 0 ? 60 : 9)), []);
});

test('a GPU that is too slow gets fewer pixels until the rate holds, and stays there', () => {
  const pace = createPace(1.5);
  const cost = (dpr: number) => 26 * (dpr / 1.5) ** 2; // 26 ms at full resolution: 30 fps
  const changes = play(pace, 60, cost);
  assert.ok(cost(pace.dpr) <= 1000 / 60, `still slow at ${pace.dpr}`);
  assert.ok(pace.dpr >= 0.7);
  assert.ok(changes.length <= 4, `changed ${changes.length} times: ${changes}`);
  assert.deepEqual(play(pace, 60, cost), [], 'changes again once settled');
});

test('a step that helps without showing yet is followed by another', () => {
  const pace = createPace(2);
  const cost = (dpr: number) => 30 * (dpr / 2) ** 2; // one step: 19 ms, still two refreshes
  play(pace, 60, cost);
  assert.ok(cost(pace.dpr) <= 1000 / 60);
});

test('slowness that is not the GPU’s gives the resolution back, for good', () => {
  const pace = createPace(1.5);
  const changes = play(pace, 60, () => 30);
  assert.equal(pace.dpr, 1.5);
  assert.equal(changes.at(-1), 1.5);
  assert.deepEqual(play(pace, 60, () => 30), []);
});

test('never under its least', () => {
  const pace = createPace(1.5, 1);
  play(pace, 120, (dpr) => 80 * dpr);
  assert.ok(pace.dpr >= 1);
});

test('pauses are not counted', () => {
  const pace = createPace(1.5);
  for (let i = 0; i < 400; i++) assert.equal(pace.frame(i % 30 === 0 ? 400 : 16.7), undefined);
});

test('a heavy stretch over, it tries its resolution again, once', () => {
  const pace = createPace(1.5);
  play(pace, 4, (dpr) => 24 * (dpr / 1.5) ** 2);
  const low = pace.dpr;
  assert.ok(low < 1.5);
  const changes = play(pace, 60, () => 5);
  assert.deepEqual(changes, [low / 0.8 > 1.5 ? 1.5 : low / 0.8]);
});

test('a 120 Hz screen is held at 120', () => {
  const pace = createPace(2);
  play(pace, 10, () => 5, 120);
  const cost = (dpr: number) => 12 * (dpr / 2) ** 2; // 60 fps at full resolution
  play(pace, 60, cost, 120);
  assert.ok(cost(pace.dpr) <= 1000 / 120);
});

test('a scene at a few frames a second is helped too', () => {
  const pace = createPace(1.5);
  const cost = (dpr: number) => 160 * (dpr / 1.5) ** 2;
  play(pace, 120, cost);
  assert.ok(pace.dpr < 0.8, `left at ${pace.dpr}`);
});
