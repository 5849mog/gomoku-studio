import test from "node:test";
import assert from "node:assert/strict";
import { GomokuEngine, detectCapabilities, selectVariant } from "../engine.js";
import { createEngineWorker } from "../remote-engine.js";

class FakeWorker {
  sent = [];
  postMessage(message) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  send(data) { this.onmessage({ data }); }
}
function setup() {
  const workers = [];
  const events = [];
  const stats = [];
  const engine = new GomokuEngine({ onState: e => events.push(e), onStats: e => stats.push(e), capabilities: { simd: true, multi: false, threads: 1 },
    workerFactory: () => { const worker = new FakeWorker(); workers.push(worker); return worker; } });
  return { engine, workers, events, stats };
}
const position = () => { const board = new Uint8Array(225); board[112] = 1; return board; };

test("background stats are streamed, late results ignored, and foreground search reuses the worker", async () => {
  const { engine, workers, events, stats } = setup();
  const board = new Uint8Array(225);
  const background = engine.ponder({ board, sideToMove: 1, requestId: 1 });
  workers[0].send({ type: "ready" }); await background;
  assert.equal(events.at(-1).pondering, true);
  workers[0].send({ type: "stats", phase: "ponder", requestId: 1, stats: { depth: 10 } });
  assert.equal(stats.at(-1).phase, "ponder");
  board[112] = 1;
  const search = engine.search({ board, sideToMove: 2, timeMs: 1000, requestId: 2 });
  await Promise.resolve();
  assert.ok(workers[0].sent.some(message => message.type === "stop-ponder"));
  workers[0].send({ type: "stats", phase: "ponder", requestId: 1, stats: { depth: 50 } });
  workers[0].send({ type: "move", requestId: 1, result: { index: 112 } });
  assert.equal(stats.at(-1).stats.depth, 10);
  assert.equal(engine.pending.requestId, 2);
  workers[0].send({ type: "move", requestId: 2, result: { index: 113 } });
  assert.equal((await search).index, 113);
  assert.equal(workers.length, 1);
  engine.dispose();
});

test("opt-in background diagnostics survive stopping but ignore a discarded worker", async () => {
  const workers = [], slices = [];
  const engine = new GomokuEngine({ onPonderSlice: slice => slices.push(slice),
    capabilities: { simd: true, multi: false, threads: 1 },
    workerFactory: () => { const worker = new FakeWorker(); workers.push(worker); return worker; } });
  const pending = engine.ponder({ board: new Uint8Array(225), sideToMove: 1, requestId: 1 });
  assert.equal(workers[0].sent[0].reportSlices, true);
  workers[0].send({ type: "ready" }); await pending;
  engine.stopPonder();
  workers[0].send({ type: "ponder-slice", result: { nodes: 44 } });
  assert.equal(slices.length, 1);
  engine.reset(); workers[0].send({ type: "ponder-slice", result: { nodes: 999 } });
  assert.equal(slices.length, 1); engine.dispose();
});

test("reset cancels waiting background initialization and a fresh black opening is accepted", async () => {
  const { engine, workers, stats } = setup();
  const background = engine.ponder({ board: new Uint8Array(225), sideToMove: 1, requestId: 1 });
  const cancelled = assert.rejects(background, { name: "AbortError" });
  engine.reset(); await cancelled;
  const opening = engine.search({ board: new Uint8Array(225), sideToMove: 1, requestId: 2 });
  workers[1].send({ type: "ready" }); await Promise.resolve();
  workers[0].send({ type: "stats", phase: "ponder", requestId: 1, stats: { depth: 99 } });
  assert.equal(stats.length, 0);
  workers[1].send({ type: "move", requestId: 2, result: { index: 112 } });
  assert.equal((await opening).index, 112);
  engine.dispose();
});

test("capability selection does not require shared memory on ordinary hosting", () => {
  assert.equal(selectVariant({ simd: true, multi: false }), "rapfi-single-simd128");
  assert.equal(selectVariant({ simd: false, multi: true }), "rapfi-multi");
  const cap = detectCapabilities({ WebAssembly, navigator: { hardwareConcurrency: 16 }, crossOriginIsolated: true, SharedArrayBuffer });
  assert.equal(cap.threads, 4);
  const tiny = detectCapabilities({ WebAssembly, navigator: { hardwareConcurrency: 1 }, crossOriginIsolated: true, SharedArrayBuffer });
  assert.equal(tiny.threads, 1);
  assert.equal(detectCapabilities({ WebAssembly, crossOriginIsolated: false }).multi, false);
});

test("search preserves input, collects stats and reuses the worker", async () => {
  const { engine, workers, stats } = setup();
  const board = position();
  const original = board.slice();
  const first = engine.search({ board, sideToMove: 2, timeMs: 5000, requestId: 1 });
  workers[0].send({ type: "ready" });
  await Promise.resolve();
  workers[0].send({ type: "stats", requestId: 1, stats: { nodes: 321, depth: 5 } });
  assert.equal(stats[0].phase, "search");
  assert.equal(stats[0].stats.depth, 5);
  assert.equal(stats[0].sideToMove, 2);
  workers[0].send({ type: "move", requestId: 1, result: { index: 113, elapsed: 40 } });
  assert.equal((await first).nodes, 321);
  assert.deepEqual(board, original);
  const second = engine.search({ board, sideToMove: 2, requestId: 2 });
  await Promise.resolve();
  workers[0].send({ type: "move", requestId: 2, result: { index: 97 } });
  await second;
  assert.equal(workers.length, 1);
  engine.dispose();
});

test("cancellation rejects the pending search and old responses cannot resolve a new one", async () => {
  const { engine, workers } = setup();
  const first = engine.search({ board: position(), sideToMove: 2, requestId: 1 });
  workers[0].send({ type: "ready" });
  await Promise.resolve();
  const rejected = assert.rejects(first, { name: "AbortError" });
  engine.cancel();
  await rejected;
  const second = engine.search({ board: position(), sideToMove: 2, requestId: 2 });
  workers[1].send({ type: "ready" });
  await Promise.resolve();
  workers[0].send({ type: "move", requestId: 1, result: { index: 113 } });
  workers[1].send({ type: "move", requestId: 1, result: { index: 114 } });
  workers[1].send({ type: "error", requestId: 1, message: "stale failure" });
  assert.equal(engine.pending.requestId, 2);
  workers[1].send({ type: "move", requestId: 2, result: { index: 97 } });
  assert.equal((await second).index, 97);
  assert.ok(workers[0].terminated);
  engine.dispose();
});

test("occupied, out-of-range and malformed engine moves fail without a fallback", async () => {
  for (const index of [112, -1, 225, NaN]) {
    const { engine, workers, events } = setup();
    const search = engine.search({ board: position(), sideToMove: 2, requestId: 1 });
    workers[0].send({ type: "ready" });
    await Promise.resolve();
    workers[0].send({ type: "move", requestId: 1, result: { index } });
    await assert.rejects(search, /无效/);
    assert.equal(events.at(-1).state, "error");
    assert.equal(workers.length, 1);
  }
});

test("a synchronous initialization failure can be retried", async () => {
  let attempts = 0;
  const worker = new FakeWorker();
  const engine = new GomokuEngine({ workerFactory: () => { if (++attempts === 1) throw new Error("offline"); return worker; } });
  await assert.rejects(engine.init(), /offline/);
  const retry = engine.init();
  worker.send({ type: "ready" });
  await retry;
  assert.equal(attempts, 2);
  engine.dispose();
});

test("recommendations are read-only, reuse the worker and reject malformed alternative sets", async () => {
  const { engine, workers } = setup();
  const board = position(), original = board.slice();
  const first = engine.search({ board, sideToMove: 2, timeMs: 2000, requestId: 1, multiPV: 2 });
  workers[0].send({ type: "ready" }); await Promise.resolve();
  assert.equal(workers[0].sent.at(-1).multiPV, 2);
  workers[0].send({ type: "move", requestId: 1, result: { index: 113, recommendations: [{ index: 113 }, { index: 127 }] } });
  assert.equal((await first).recommendations.length, 2);
  assert.deepEqual(board, original);
  const second = engine.search({ board, sideToMove: 2, timeMs: 1000, requestId: 2 });
  await Promise.resolve();
  assert.equal(workers[0].sent.at(-1).multiPV, 1);
  workers[0].send({ type: "move", requestId: 2, result: { index: 97 } }); await second;
  assert.equal(workers.length, 1); engine.dispose();
  for (const recommendations of [undefined, [], [{ index: 112 }], [{ index: 225 }], [{ index: 113 }, { index: 113 }]]) {
    const { engine, workers } = setup();
    const job = engine.search({ board, sideToMove: 2, timeMs: 2000, requestId: 1, multiPV: 2 });
    workers[0].send({ type: "ready" }); await Promise.resolve();
    workers[0].send({ type: "move", requestId: 1, result: { index: 113, recommendations } });
    await assert.rejects(job, /无效推荐/); engine.dispose();
  }
});

class EventWorker extends EventTarget {
  sent = [];
  postMessage(message) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  send(data) {
    const event = new MessageEvent('message', { data });
    this.dispatchEvent(event);
    this.onmessage?.(event);
  }
}

test('independent message listener survives onmessage replacement in multiple workers', async () => {
  const workers = [];
  const make = () => new GomokuEngine({ workerFactory: () => { const w = new EventWorker(); workers.push(w); return w; } });
  const engines = [make(), make()];
  const jobs = engines.map((e, i) => e.search({ board: position(), sideToMove: 2, requestId: i + 1 }));
  workers.forEach(w => w.send({ type: 'ready' }));
  await Promise.resolve();
  let replacements = 0;
  for (const w of workers) {
    const previous = w.onmessage;
    w.onmessage = event => {
      if (event.data.type !== 'move') return previous?.(event);
      replacements++;
      previous?.({ data: { ...event.data, result: { ...event.data.result, index: 0 } } });
    };
  }
  workers.forEach((w, i) => w.send({ type: 'move', requestId: i + 1, result: { index: 113 + i } }));
  assert.deepEqual((await Promise.all(jobs)).map(x => x.index), [113, 114]);
  assert.equal(replacements, 2);
  engines.forEach(e => e.dispose());
});

test('search freezes the allowed range and checks both move and recommendations', async () => {
  for (const result of [
    { index: 114, recommendations: [{ index: 113 }] },
    { index: 113, recommendations: [{ index: 113 }, { index: 114 }] }
  ]) {
    const { engine, workers } = setup();
    const allowedMoves = [113, 127];
    const job = engine.search({ board: position(), sideToMove: 2, requestId: 1, multiPV: 2, allowedMoves });
    allowedMoves.push(114);
    workers[0].send({ type: 'ready' }); await Promise.resolve();
    assert.deepEqual(workers[0].sent.at(-1).allowedMoves, [113, 127]);
    workers[0].send({ type: 'move', requestId: 1, result });
    await assert.rejects(job, /无效/); engine.dispose();
  }
  const { engine, workers } = setup();
  const job = engine.search({ board: position(), sideToMove: 2, requestId: 2, multiPV: 2, allowedMoves: [113, 127] });
  workers[0].send({ type: 'ready' }); await Promise.resolve();
  workers[0].send({ type: 'move', requestId: 2, result: { index: 113, recommendations: [{ index: 113 }, { index: 127 }] } });
  assert.equal((await job).index, 113); engine.dispose();
});

test('legacy multi-PV results may omit recommendations, but supplied candidates remain restricted', async () => {
  const { engine, workers } = setup();
  const search = engine.search({ board: position(), sideToMove: 2, requestId: 1, multiPV: 3, allowedMoves: [113, 127] });
  workers[0].send({ type: 'ready' }); await Promise.resolve();
  workers[0].send({ type: 'move', requestId: 1, result: { index: 113 } });
  assert.equal((await search).index, 113);
  const invalid = engine.search({ board: position(), sideToMove: 2, requestId: 2, multiPV: 3, allowedMoves: [113, 127] });
  await Promise.resolve();
  workers[0].send({ type: 'move', requestId: 2, result: { index: 113, recommendations: [{ index: 114 }] } });
  await assert.rejects(invalid, /无效推荐/); engine.dispose();
});


test('search rejects a substituted legal index when supplied coordinates disagree', async () => {
  for (const result of [
    { index: 113, x: 7, y: 7 },
    { index: 113, x: 8, y: 6 },
    { index: 113, x: '8', y: 7 },
    { index: 113, x: 8, y: 7, recommendations: [{ index: 127, x: 8, y: 7 }] }
  ]) {
    const { engine, workers } = setup();
    const job = engine.search({ board: position(), sideToMove: 2, requestId: 1, multiPV: result.recommendations ? 2 : 1 });
    workers[0].send({ type: 'ready' }); await Promise.resolve();
    workers[0].send({ type: 'move', requestId: 1, result });
    await assert.rejects(job, /无效/); engine.dispose();
  }
});

test('matching, partially supplied and index-only coordinates remain compatible', async () => {
  for (const result of [{ index: 113 }, { index: 113, x: 8 }, { index: 113, y: 7 }, { index: 113, x: 8, y: 7 }]) {
    const { engine, workers } = setup();
    const job = engine.search({ board: position(), sideToMove: 2, requestId: 1 });
    workers[0].send({ type: 'ready' }); await Promise.resolve();
    workers[0].send({ type: 'move', requestId: 1, result });
    assert.equal((await job).index, 113); engine.dispose();
  }
});

test('matching recommendation coordinates and omitted fields remain compatible', async () => {
  const { engine, workers } = setup();
  const job = engine.search({ board: position(), sideToMove: 2, requestId: 1, multiPV: 2 });
  workers[0].send({ type: 'ready' }); await Promise.resolve();
  workers[0].send({ type: 'move', requestId: 1, result: { index: 113, x: 8, y: 7,
    recommendations: [{ index: 113, x: 8, y: 7 }, { index: 127 }] } });
  assert.deepEqual((await job).recommendations.map(move => move.index), [113, 127]); engine.dispose();
});

test('a transport cannot change the board snapshot used to reject occupied results', async () => {
  const worker = new FakeWorker(); let changed = 0;
  const send = worker.postMessage.bind(worker);
  worker.postMessage = message => {
    if (message.type === 'search') { message.board[112] = 0; changed++; }
    send(message);
  };
  const engine = new GomokuEngine({ workerFactory: () => worker });
  const job = engine.search({ board: position(), sideToMove: 2, requestId: 1 });
  worker.send({ type: 'ready' }); await Promise.resolve();
  assert.equal(changed, 1); assert.equal(worker.sent.at(-1).board[112], 0);
  worker.send({ type: 'move', requestId: 1, result: { index: 112, x: 7, y: 7 } });
  await assert.rejects(job, /无效/); engine.dispose();
});

test('bundled local workers require complete matching coordinates while custom adapters remain compatible', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  let worker;
  globalThis.Worker = class extends FakeWorker { constructor() { super(); worker = this; } };
  try {
    for (const result of [{ index: 113 }, { index: 113, x: 8 }, { index: 113, y: 7 }]) {
      const engine = new GomokuEngine({ workerFactory: () => createEngineWorker(new URL('https://example.test/worker.js')) });
      const job = engine.search({ board: position(), sideToMove: 2, requestId: 1 });
      worker.send({ type: 'ready' }); await Promise.resolve();
      worker.send({ type: 'move', requestId: 1, result });
      await assert.rejects(job, /无效落点/); engine.dispose();
    }
    const engine = new GomokuEngine({ workerFactory: () => createEngineWorker(new URL('https://example.test/worker.js')) });
    const job = engine.search({ board: position(), sideToMove: 2, requestId: 2 });
    worker.send({ type: 'ready' }); await Promise.resolve();
    worker.send({ type: 'move', requestId: 2, result: { index: 113, x: 8, y: 7 } });
    assert.equal((await job).index, 113); engine.dispose();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor); else delete globalThis.Worker;
  }
});
