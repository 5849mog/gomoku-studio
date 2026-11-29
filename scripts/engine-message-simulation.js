import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile, unlink } from 'node:fs/promises';
import { GomokuEngine } from '../engine.js';

// Compare the checked-in baseline against the current receiver with the same
// worker-shaped double; the browser test exercises the real UI and Rapfi.
const file = new URL(`../.engine-baseline-${process.pid}.mjs`, import.meta.url);
const source = execFileSync('git', ['show', '419c4ef296aeb9ab3c85e95854e14e4e1aeaa585:engine.js'], { encoding: 'utf8' });
class WorkerDouble extends EventTarget {
  postMessage(data) {
    if (data.type !== 'search') return;
    const handler = this.onmessage;
    this.onmessage = event => {
      if (event.data.type !== 'move') return handler?.(event);
      this.replacements++;
      handler?.({ data: { ...event.data, result: { ...event.data.result, index: 0 } } });
    };
  }
  replacements = 0;
  terminate() {}
  send(data) { const e = new MessageEvent('message', { data }); this.dispatchEvent(e); this.onmessage?.(e); }
}
async function run(Engine) {
  const worker = new WorkerDouble(), engine = new Engine({ workerFactory: () => worker });
  try {
    const result = engine.search({ board: new Uint8Array(225), sideToMove: 1, requestId: 1 });
    worker.send({ type: 'ready' }); await Promise.resolve();
    worker.send({ type: 'move', requestId: 1, result: { index: 112 } });
    return { index: (await result).index, replacements: worker.replacements };
  } finally { engine.dispose(); }
}
try {
  await writeFile(file, source);
  const { GomokuEngine: Previous } = await import(file.href);
  const old = await run(Previous), current = await run(GomokuEngine);
  assert.deepEqual(old, { index: 0, replacements: 1 });
  assert.deepEqual(current, { index: 112, replacements: 1 });
  console.log('PASS simulated worker: baseline accepted 0; current retained 112; replacement executed in both');
} finally { await unlink(file).catch(() => {}); }
