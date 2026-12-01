import { pointSelector, hintDetails } from "./board-selectors.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { OpeningSession, replaySession, isAutomaticTurn } from '../opening-session.js';
import { distinctCandidates } from '../renju-rules.js';
import { createReviewUi } from '../review-ui.js';
import { createOpeningBook } from '../opening-book.js';
import { RIF_OPENINGS } from '../rif-opening-pool.js';
import { createGameArchive, ARCHIVE_KEY } from '../game-archive.js';
import { RECORD_KEY, createRecord } from '../game-record.js';

const flush = () => new Promise(done => setImmediate(done));
let fixtureId = 0;
async function environment(page, { saved = null, failSearch = false, blockSave = false, completeAssessment = false, holdSearch = false, timeMs = null } = {}) {
  const html = await readFile(new URL('../' + page, import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: `https://example.com/ai/${page}?view=simple`, pretendToBeVisual: true });
  dom.window.HTMLCanvasElement.prototype.getContext = () => ({});
  // JSDOM cannot generate browser-trusted input. Supply a trusted-event test
  // double for application behavior; real input and rejection are checked in
  // Chromium by scripts/trusted-input-qa.js without this shim.
  const trusted = event => new Proxy(event, { get(target, key) {
    if (key === 'isTrusted') return true;
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  for (const selector of ['#boardSvg', '#openingFlow', '#simpleOpeningFlow', '#recommendationLegend']) {
    const node = dom.window.document.querySelector(selector), add = node.addEventListener;
    node.addEventListener = function(type, listener, options) {
      return add.call(this, type, event => listener.call(this, trusted(event)), options);
    };
  }
  const onclick = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, 'onclick');
  for (const selector of ['#recommendButton', '#simpleRecommendButton']) {
    const node = dom.window.document.querySelector(selector);
    Object.defineProperty(node, 'onclick', { configurable: true,
      get() { return onclick.get.call(this); },
      set(listener) { onclick.set.call(this, listener && function(event) { return listener.call(this, trusted(event)); }); } });
  }
  const resizeObservers=[];
  const values = { window: dom.window, document: dom.window.document, location: dom.window.location, history: dom.window.history, localStorage: dom.window.localStorage,
    navigator: { hardwareConcurrency: 2 }, MutationObserver: dom.window.MutationObserver, Event: dom.window.Event, ResizeObserver: class {
      constructor(callback){this.callback=callback;this.targets=[];resizeObservers.push(this);}
      observe(target){this.targets.push(target);}
    } };
  let time = 0, timerId = 0, failed = false; const timers = new Map(), workers = [];
  values.setTimeout = (run, delay = 0) => { const key = ++timerId; timers.set(key, { run, at: time + delay }); return key; };
  values.clearTimeout = key => timers.delete(key);
  values.setInterval = () => 0; values.clearInterval = () => {};
  values.Worker = class {
    constructor() { workers.push(this); this.dead = false; }
    terminate() { this.dead = true; }
    postMessage(data) {
      this.last = data;if(data.type==='init')this.initMessage=data;
      if (data.type === 'init') queueMicrotask(() => this.emit({ type: 'ready' }));
      if (data.type === 'ponder') this.ponderJob = data;
      if (data.type === 'search') queueMicrotask(() => {
        (this.searches ??= []).push(data);
        if (holdSearch) return;
        if (failSearch && !failed) { failed = true; this.emit({ type: 'error', requestId: data.requestId, message: 'fixture search failure' }); return; }
        const allowed = data.allowedMoves ?? data.board.flatMap((value,index)=>value ? [] : [index]);
        const index = allowed.includes(113) ? 113 : allowed[0];
        const alternatives = [index,...allowed.filter(i=>i!==index)].slice(0,data.multiPV);
        this.emit({ type: 'move', requestId: data.requestId, result: { index, x: index % 15, y: Math.floor(index / 15), elapsed: 10,
          ...(completeAssessment ? { assessment: { depth: 12, bestIndex: index, winRate: .55, evaluation: 20, mate: null } } : {}),
          ...(data.multiPV>1 ? {recommendations:alternatives.map(index=>({index, ...(completeAssessment ? {score:20, depth:12, winRate:.55} : {})}))} : {}) } });
      });
    }
    emit(data) {
      // A local engine result always carries both protocol coordinates.
      if (data.type === 'move' && Number.isInteger(data.result?.index)
          && data.result.x === undefined && data.result.y === undefined) {
        const index = data.result.index;
        data = { ...data, result: { ...data.result, x: index % 15, y: Math.floor(index / 15) } };
      }
      if (!this.dead) this.onmessage?.({ data });
    }
  };
  const original = new Map();
  for (const [key, value] of Object.entries(values)) { original.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); }
  const storageKey = `gomoku-opening:${new URL('../', import.meta.url).pathname}:v1`;
  if (saved) localStorage.setItem(storageKey, JSON.stringify(saved));
  else if (page === 'index.html') localStorage.setItem(storageKey, JSON.stringify({record:new OpeningSession({rule:'freestyle',workflow:'duel',initialBlackSeat:0}).record(),perspective:1}));
  if(timeMs)localStorage.setItem('gomoku-thinking-ms',String(timeMs));
  if (blockSave) dom.window.Storage.prototype.setItem = () => { throw new Error('quota exceeded'); };
  const advance = ms => {
    const end = time + ms; for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break; timers.delete(next[0]); time = next[1].at; next[1].run();
    } time = end;
  };
  const close = () => {
    workers.forEach(worker => worker.terminate()); timers.clear(); dom.window.close();
    for (const [key, descriptor] of original) descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key];
  };
  return { dom, workers, storageKey, advance, close, resizeObservers, async load() { await import(`../opening-app.js?dom-case=${++fixtureId}`); await flush(); await flush(); } };
}

test('freestyle simple-mode retry preserves the existing stone and continues the failed AI turn', async () => {
  const f = await environment('index.html', { failSearch: true });
  try {
    await f.load(); document.querySelector('.hit-target:is([aria-label^="选择 H8 "],[aria-label="编辑 H8"])').dispatchEvent(new f.dom.window.MouseEvent('click', { bubbles: true }));
    await flush(); await flush();
    const retry = [...document.querySelector('#simpleStatusRow').querySelectorAll('button')].find(button => button.textContent === '重试 AI');
    assert.equal(retry.hidden, false); assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length, 1);
    assert.equal(document.querySelector('#simpleRestartLabel').textContent, '新局');
    retry.click(); await flush(); await flush();
    assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length, 2);
    assert.ok(document.querySelector('#boardSvg [data-stone="112"]')); assert.ok(document.querySelector('#boardSvg [data-stone="113"]'));
    assert.equal(retry.hidden, true);
  } finally { f.close(); }
});

const settled = async () => { for (let n = 0; n < 24; n++) await flush(); };
test('flow render bookkeeping is not exposed on live elements and game actions still update them', async () => {
 const f=await environment('index.html',{holdSearch:true});
 try {
  await f.load();
  const flows=[document.querySelector('#openingFlow'),document.querySelector('#simpleOpeningFlow')];
  assert.ok(flows.every(root=>root && !root.hasAttribute('data-content-key')));
  const before=flows.map(root=>root.textContent);
  document.querySelector('#boardSvg .hit-target:is([aria-label^="选择 H8 "],[aria-label="编辑 H8"])').dispatchEvent(new f.dom.window.MouseEvent('click',{bubbles:true}));
  await settled();
  assert.ok(flows.some((root,index)=>root.textContent!==before[index]));
  assert.ok(flows.every(root=>!root.hasAttribute('data-content-key')));
 } finally { f.close(); }
});
test('assistive input compatibility can be enabled and disabled from either menu', async () => {
 const f = await environment('index.html');
 try {
  await f.load();
  const full = document.querySelector('#recordMenu [data-input-compat]');
  const simple = document.querySelector('#simpleQuickTools [data-input-compat]');
  assert.equal(full.getAttribute('aria-checked'), 'false');
  full.click();
  assert.equal(simple.getAttribute('aria-checked'), 'true');
  assert.equal(localStorage.getItem('gomoku-assisted-input'), 'true');
  simple.click();
  assert.equal(full.getAttribute('aria-checked'), 'false');
  assert.equal(localStorage.getItem('gomoku-assisted-input'), 'false');
 } finally { f.close(); }
});
function savedSession(f) { return replaySession(JSON.parse(localStorage.getItem(f.storageKey)).record); }
function clickPoint(f, index) { document.querySelector(`#boardSvg ${pointSelector(index)}`).dispatchEvent(new f.dom.window.MouseEvent('click', { bubbles: true })); }
function publishHints(worker, indices=[110,111,113], job=worker.ponderJob) {
 worker.emit({type:'stats',phase:'ponder',requestId:job.requestId,sideToMove:job.sideToMove,sliceComplete:true,
  stats:{recommendations:indices.map(index=>({index,depth:12,score:20}))}});
}
test('a noncandidate input switches immediately to AI white hints and one automatic reply, ignoring the removed manual-mode preference',async()=>{
 const f=await environment('index.html',{holdSearch:true});
 try{
  localStorage.setItem('gomoku-candidate-reply-mode','manual');await f.load();const w=f.workers.at(-1);
  assert.equal(document.querySelectorAll('.turn-hint').length,3);assert.equal(document.querySelector('#moveCandidates'),null);
  clickPoint(f,120);await settled();const q=w.searches.at(-1);assert.equal(w.searches.length,1);assert.equal(q.multiPV,3);assert.equal(q.sideToMove,2);assert.notEqual(q.timeMs,700);
  assert.equal(document.querySelectorAll('.turn-hint').length,0);
  w.emit({type:'stats',requestId:q.requestId,sideToMove:2,stats:{recommendations:[110,111,113].map(index=>({index,depth:12}))}});f.advance(100);await settled();
  assert.equal(document.querySelectorAll('.turn-hint').length,3);assert.equal(String(hintDetails(document.querySelector('.turn-hint')).color),'2');
  w.emit({type:'move',requestId:q.requestId,result:{index:113}});await settled();assert.equal(document.querySelectorAll('[data-stone]').length,2);
  assert.equal(document.querySelectorAll('.turn-hint').length,0);publishHints(w,[110,111,114]);f.advance(100);await settled();
  assert.equal(String(hintDetails(document.querySelector('.turn-hint')).color),'1');assert.equal(w.searches.length,1);
  assert.doesNotMatch(document.body.textContent,/未命中|榜外|落子复核|自选应手/);
 }finally{f.close();}
});
test('follow hints switch black and white, reject the old job and ignore analysis perspective',async()=>{
 const board=new Uint8Array(225);board[112]=1;board[97]=2;
 const s=new OpeningSession({rule:'taraguchi10',workflow:'follow',seed:{board,sideToMove:1}}),f=await environment('renju.html',{saved:{record:s.record(),perspective:2}});
 try{
  await f.load();const w=f.workers.at(-1),old=w.ponderJob;publishHints(w);f.advance(100);assert.equal(String(hintDetails(document.querySelector('.turn-hint')).color),'1');
  clickPoint(f,120);await settled();assert.equal(w.searches,undefined);assert.equal(document.querySelectorAll('.turn-hint').length,0);
  publishHints(w,[110,111,114]);f.advance(100);assert.equal(String(hintDetails(document.querySelector('.turn-hint')).color),'2');
  publishHints(w,[121,122,123],old);f.advance(100);
  assert.equal(String(hintDetails(document.querySelector('.turn-hint')).index),'110');
  const color=document.querySelector('#colorSelect');color.value='1';color.dispatchEvent(new f.dom.window.Event('change'));await settled();
  assert.equal(String(hintDetails(document.querySelector('.turn-hint')).color),'2');
  clickPoint(f,121);await settled();publishHints(f.workers.at(-1),[110,111,114]);f.advance(100);assert.equal(String(hintDetails(document.querySelector('.turn-hint')).color),'1');
  document.querySelector('#undoButton').click();await settled();assert.equal(savedSession(f).board[121],0);assert.equal(document.querySelectorAll('.turn-hint').length,0);
 }finally{f.close();}
});
function verifyFormalDom(f, s) {
  assert.equal(document.querySelector('#boardSvg').dataset.stage, s.stage);
  assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length, s.moves.length);
  assert.equal(document.querySelectorAll('#boardSvg [data-proposal]').length, s.candidates.length);
  assert.equal(document.querySelectorAll('dialog[open]').length, 0);
  assert.equal(document.querySelector('#retryButton').hidden, true);
  assert.equal(JSON.parse(localStorage.getItem(f.storageKey)).perspective, s.playerColor);
  if (!['play', 'w6'].includes(s.stage)) assert.equal(document.querySelector('#simpleWinRate').dataset.state, 'waiting');
}

// Actual application entry point, rendered inline controls, stored records and
// automatic-turn scheduling. The Worker is deterministic; native engine
// strength and legal search are checked separately by formal-modes-eval.js.
const formalBranches = [
  ...[0,1].flatMap(opener => [0,1].map(mask => ({rule:'rif', opener, mask, ten:false}))),
  ...[0,1].flatMap(opener => Array.from({length:32}, (_,mask) => ({rule:'taraguchi10', opener, mask, ten:false}))),
  ...[0,1].flatMap(opener => Array.from({length:8}, (_,mask) => ({rule:'taraguchi10', opener, mask, ten:true})))
];
for (const branch of formalBranches) test(`formal simple app: ${branch.rule} seat${branch.opener} mask${branch.mask} ${branch.ten?'ten':'normal'}`, async () => {
  const setup = new OpeningSession({rule:branch.rule, workflow:'copilot', initialBlackSeat:null});
  const f = await environment('renju.html', {saved:{record:setup.record(), perspective:1}, completeAssessment:true});
  try {
    await f.load(); document.querySelector(`#simpleOpeningFlow [data-flow-action="start"][data-value="${branch.opener}"]`).click(); await settled();
    let s = savedSession(f), expectedBlack = branch.opener, actions = 0;
    while (s.stage !== 'play') {
      assert.ok(++actions < 30, 'Opening must finish'); verifyFormalDom(f, s);
      assert.equal(isAutomaticTurn(s), false, 'Automatic groups finish before external input');
      if (s.decision) {
        const turn = branch.rule === 'rif' ? 0 : {swap1:0,swap2:1,swap3:2,route4:3,swap5:4}[s.stage];
        const choice = branch.ten && s.stage==='route4' ? 'ten' : branch.mask & (1<<turn) ? 'swap' : 'keep';
        const board = s.board.slice();
        document.querySelector(`#simpleOpeningFlow [data-flow-action="decision"][data-value="${choice}"]`).click();
        if (choice === 'swap') expectedBlack = 1-expectedBlack;
        await settled(); const next=savedSession(f);
        assert.equal(next.blackSeat, expectedBlack);
        for (const [index,value] of board.entries()) if (value) assert.equal(next.board[index], value, 'Swaps never recolor stones');
      } else if (s.stage === 'choose') {
        assert.equal(s.actor,1); const selected=s.candidates.at(-1);
        if(s.candidates.length<=2) document.querySelector(`#simpleOpeningFlow [data-flow-action="select"][data-value="${selected}"]`).click();
        else clickPoint(f,selected); // Ten proposals are selected on the board.
        await settled();
        assert.equal(savedSession(f).board[selected],1);
      } else {
        assert.equal(s.actor,1);
        const index = s.offerCount ? distinctCandidates(s.board,[...s.candidates,...s.allowedMoves({safe:true})])[s.candidates.length] : s.allowedMoves({safe:true})[0];
        clickPoint(f,index); await settled();
        if (s.offerCount) {
          const next=savedSession(f);
          if (next.stage.startsWith('offer') || next.stage==='choose') assert.equal(next.moves.length,4);
        }
      }
      s=savedSession(f);
    }
    verifyFormalDom(f,s); assert.equal(s.blackSeat,expectedBlack); assert.equal(s.actor,1);
    const before=s.record(), ownColor=s.playerColor, count=s.moves.length, opponent=s.allowedMoves({safe:true})[0];
    clickPoint(f,opponent); await settled(); s=savedSession(f);
    assert.equal(s.moves.length,count+2); assert.equal(s.colors.at(-1),ownColor); assert.equal(s.events.at(-1).automatic,true); assert.equal(s.actor,1);
    assert.equal(document.querySelector('#simpleWinRate').dataset.state,'rated');
    assert.equal(JSON.parse(localStorage.getItem(f.storageKey)).analysis.playerColor,ownColor);
    const lastSearch=f.workers.at(-1).searches.at(-1); assert.equal(lastSearch.multiPV,3); assert.equal(lastSearch.sideToMove,ownColor);
    document.querySelector('#simpleUndoButton').click(); await settled();
    assert.deepEqual(savedSession(f).record(),before, 'Undo removes one external move and its AI answer');
  } finally { f.close(); }
});

for (const rule of ['rif','taraguchi10']) test(`${rule}: reload partial proposals and resume selection with the same colors`, async () => {
  const s=new OpeningSession({rule,workflow:'copilot',initialBlackSeat:1});
  for(const index of [112,97,96,128]) { s.apply({type:'stone',index}); if(s.decision && s.stage!=='route4') s.apply({type:'decision',choice:'keep'}); }
  if(s.stage==='route4') s.apply({type:'decision',choice:'ten'});
  const count=s.offerCount, points=distinctCandidates(s.board,s.allowedMoves({safe:true})).slice(0,count);
  for(const index of points.slice(0,count-1)) s.apply({type:'offer',index});
  const f=await environment('renju.html',{saved:{record:s.record(),perspective:2},completeAssessment:true});
  try {
    await f.load(); await settled(); verifyFormalDom(f,savedSession(f));
    assert.deepEqual(savedSession(f).candidates,s.candidates);
    clickPoint(f,points.at(-1)); await settled(); const next=savedSession(f);
    assert.equal(next.moves.length,6); assert.equal(next.stage,'play'); assert.equal(next.actor,1);
    assert.equal(next.colors[4],1); assert.equal(next.colors[5],2); assert.equal(next.candidates.length,0);
    assert.equal(next.record().events.filter(e=>e.type==='select').length,1);
  } finally { f.close(); }
});

for (const rule of ['rif','taraguchi10']) test(`${rule}: a late opening search cannot add stones after starting a new game`, async () => {
  const s=new OpeningSession({rule,workflow:'copilot',initialBlackSeat:1});
  for(const index of [112,97,96]) {s.apply({type:'stone',index}); if(s.decision) s.apply({type:'decision',choice:'keep'});}
  const f=await environment('renju.html',{saved:{record:s.record(),perspective:2},holdSearch:true});
  try {
    await f.load(); await settled(); const worker=f.workers.at(-1), job=worker.searches.at(-1); assert.ok(job);
    document.querySelector('#simpleRestart').click(); await settled();
    worker.emit({type:'move',requestId:job.requestId,result:{index:113,x:8,y:7,assessment:{depth:12,bestIndex:113,winRate:.8,mate:null}}}); await settled();
    const next=savedSession(f); assert.equal(next.stage,'setup'); assert.equal(next.moves.length,0); assert.equal(next.events.length,0);
    assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length,0);
  } finally {f.close();}
});

test('Renju automatic reply shares its search with three board hints, and its explicit recommendation still requests two', async () => {
  const board = new Uint8Array(225); board[112]=1; board[97]=2;
  const session = new OpeningSession({ rule:'rif', workflow:'copilot', seed:{board,sideToMove:1} });
  const f = await environment('renju.html',{saved:{record:session.record(),perspective:1}});
  try {
    await f.load(); const worker=f.workers.at(-1);
    assert.equal(worker.searches[0].multiPV,3);
    assert.equal(worker.searches[0].sideToMove,1);
    assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length,3);
    document.querySelector('#simpleRecommendButton').click(); await flush(); await flush();
    assert.equal(worker.searches.at(-1).multiPV,2);
    assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length,3);
  } finally { f.close(); }
});

test('storage errors are visibly mirrored inline in simple mode and clear when the original notice clears', async () => {
  const f = await environment('index.html', { blockSave: true });
  try {
    await f.load(); document.querySelector('.hit-target:is([aria-label^="选择 H8 "],[aria-label="编辑 H8"])').dispatchEvent(new f.dom.window.MouseEvent('click', { bubbles: true }));
    await flush(); await flush();
    const notice = document.querySelector('.simple-notice'); assert.equal(notice.hidden, false); assert.match(notice.textContent, /暂未保存/);
    assert.equal(document.querySelector('.simple-mode') !== null, true);
    document.querySelector('#gameNotice').hidden = true; await flush(); assert.equal(notice.hidden, true);
    assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length, 2);
  } finally { f.close(); }
});

test('Renju coalesces statistic bursts, periodically saves assessments, and preserves the last assessment on hide', async () => {
  const session = new OpeningSession({ rule: 'renju', workflow: 'follow', initialBlackSeat: 0 });
  session.apply({ type: 'stone', index: 112 });
  const f = await environment('renju.html', { saved: { record: session.record(), perspective: 1 } });
  try {
    await f.load(); const worker = f.workers.at(-1), job = worker.ponderJob; assert.ok(job);
    for (let n = 0; n < 20; n++) worker.emit({ type: 'stats', phase: 'ponder', requestId: job.requestId,
      stats: { depth: n + 1, assessment: { depth: n + 1, bestIndex: 113, winRate: .8, mate: null } } });
    assert.equal(document.querySelector('#searchDepth').textContent, '—');
    f.advance(100); assert.equal(document.querySelector('#searchDepth').textContent, '20');
    f.advance(400); const saved = JSON.parse(localStorage.getItem(f.storageKey)); assert.equal(saved.analysis.points.at(-1).depth, 20);
    worker.emit({ type: 'stats', phase: 'ponder', requestId: job.requestId,
      stats: { depth: 21, assessment: { depth: 21, bestIndex: 113, winRate: .75, mate: null } } });
    Object.defineProperty(document, 'hidden', { value: true }); document.dispatchEvent(new f.dom.window.Event('visibilitychange'));
    const hiddenSaved = JSON.parse(localStorage.getItem(f.storageKey)); assert.equal(hiddenSaved.analysis.points.at(-1).depth, 21);
  } finally { f.close(); }
});

test('restoring a terminal Renju record always replaces an older estimated rate with the actual result', async () => {
  const session = new OpeningSession({ rule: 'renju', workflow: 'follow', initialBlackSeat: 0 });
  for (const index of [105, 0, 106, 1, 107, 2, 108, 3, 109]) session.apply({ type: 'stone', index });
  const analysis = { version: 1, playerColor: 1, positionKey: 'renju:opening', moves: session.moves,
    points: [{ ply: session.moves.length, winRate: .25, depth: 8, forcedColor: 0, bestIndex: 114, kind: 'engine' }] };
  const f = await environment('renju.html', { saved: { record: session.record(), perspective: 1, analysis } });
  try {
    await f.load(); const point = JSON.parse(localStorage.getItem(f.storageKey)).analysis.points.at(-1);
    assert.equal(point.kind, 'result'); assert.equal(point.winRate, 1); assert.equal(document.querySelector('#playerWinRate').textContent, '100%');
    assert.equal(f.workers.length, 0);
  } finally { f.close(); }
});

test('review proposal overlays remain single instances during repeated seeks and reflect candidate changes', async () => {
  const s = new OpeningSession({ rule: 'rif', workflow: 'follow', initialBlackSeat: 0 });
  for (const index of [112, 97, 96, 128]) {
    s.apply({ type: 'stone', index }); if (s.decision) s.apply({ type: 'decision', choice: 'keep' });
  }
  const offers = s.allowedMoves({ safe: true }).slice(0, 2);
  for (const index of offers) s.apply({ type: 'offer', index }); s.apply({ type: 'select', index: offers[0] });
  while (!s.winner) s.apply({ type: 'stone', index: s.allowedMoves({ safe: true })[0] });
  const f = await environment('renju.html');
  try {
    const root = document.createElement('div'); document.body.append(root);
    const review = createReviewUi(root, { search: () => new Promise(() => {}), cancelSearch() {}, close() {}, newGame() {} });
    void review.open(s.record());
    const first = s.events.findIndex(event => event.type === 'offer') + 1, timeline = root.querySelector('[data-timeline]');
    const seek = value => { timeline.value = value; timeline.oninput({ target: timeline }); };
    for (let n = 0; n < 20; n++) seek(first);
    assert.equal(root.querySelectorAll('.review-candidate').length, 1);
    seek(first + 1); assert.equal(root.querySelectorAll('.review-candidate').length, 2);
    seek(first); assert.equal(root.querySelectorAll('.review-candidate').length, 1); review.dispose();
  } finally { f.close(); }
});

test('RIF simple-mode automatic starts use a complete varied opening and retain numbered stones and inline swaps', async () => {
  const f = await environment('renju.html');
  try {
    await f.load();
    document.querySelector('#simpleOpeningFlow [data-flow-action="start"][data-value="0"]').click();
    await flush(); await flush();
    const saved = JSON.parse(localStorage.getItem(f.storageKey)), restored = new OpeningSession(saved.record);
    for (const event of saved.record.events) restored.apply(event);
    assert.equal(restored.stage, 'swap3'); assert.deepEqual(restored.colors, [1, 2, 1]);
    assert.ok(RIF_OPENINGS.some(entry => entry.key === saved.openingPlan.key));
    assert.deepEqual(restored.moves, saved.openingPlan.points);
    assert.deepEqual([...document.querySelectorAll('#boardSvg [data-order-number]')].map(node => node.textContent), ['1', '2', '3']);
    assert.equal(document.querySelectorAll('#simpleOpeningFlow [data-flow-action="decision"]').length, 2);
    assert.equal(document.querySelectorAll('dialog[open]').length, 0);
    assert.equal(f.workers.length, 0);
    const previous = saved.openingPlan.key;
    document.querySelector('#simpleRestart').click();
    document.querySelector('#simpleOpeningFlow [data-flow-action="start"][data-value="0"]').click();
    await flush(); await flush();
    const next = JSON.parse(localStorage.getItem(f.storageKey)); assert.notEqual(next.openingPlan.key, previous);
    assert.equal(next.record.events.filter(event => event.type === 'stone').length, 3);
  } finally { f.close(); }
});

test('RIF reload continues its stored third stone without changing the existing two or searching a replacement opening', async () => {
  const s = new OpeningSession({ rule: 'rif', workflow: 'copilot', initialBlackSeat: 0 });
  const book = createOpeningBook({ pool: RIF_OPENINGS, random: () => 0 }), plan = book.plan(s);
  for (const index of plan.points.slice(0, 2)) s.apply({ type: 'stone', index }, { automatic: true });
  const f = await environment('renju.html', { saved: { record: s.record(), perspective: 1, openingPlan: book.snapshot(s) } });
  try {
    await f.load(); const saved = JSON.parse(localStorage.getItem(f.storageKey));
    assert.deepEqual(saved.record.events.filter(event => event.type === 'stone').map(event => event.index), plan.points);
    assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length, 3);
    assert.equal(document.querySelector('#simpleOpeningFlow').dataset.stage, 'swap3');
    assert.equal(f.workers.length, 0);
  } finally { f.close(); }
});

test('RIF opponent opening input is preserved and does not activate the automatic opening book', async () => {
  const s = new OpeningSession({ rule: 'rif', workflow: 'copilot', initialBlackSeat: 1 });
  s.apply({ type: 'stone', index: 112 }); s.apply({ type: 'stone', index: 97 });
  const f = await environment('renju.html', { saved: { record: s.record(), perspective: 2 } });
  try {
    await f.load(); const saved = JSON.parse(localStorage.getItem(f.storageKey));
    assert.equal(saved.openingPlan, null); assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length, 2);
    assert.equal(document.querySelector('#simpleOpeningFlow').dataset.stage, 'b3');
    assert.match(document.querySelector('#simpleOpeningFlow').textContent, /录入对方前三子/);
    assert.equal(f.workers.at(-1).searches, undefined);
    assert.equal(f.workers.at(-1).ponderJob.sideToMove, 1);
  } finally { f.close(); }
});

const byText = text => [...document.querySelectorAll('button')].find(b=>b.textContent===text);
test('freestyle deep mode uses adaptive budget, pauses without placing a move, and ignores a late result before continuing',async()=>{
  const f=await environment('index.html',{holdSearch:true,timeMs:30000});
  try {
    await f.load();clickPoint(f,112);await settled();const old=f.workers.at(-1),job=old.searches.at(-1);assert.ok(job.timeMs>0&&job.timeMs<=6000);
    assert.equal(byText('暂停思考').hidden,false);byText('暂停思考').click();await settled();
    assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length,1);assert.equal(byText('继续思考').hidden,false);
    old.onmessage({data:{type:'move',requestId:job.requestId,result:{index:113,x:8,y:7}}});await settled();assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length,1);
    const resume=byText('继续思考');resume.click();await settled();const next=f.workers.at(-1),search=next.searches.at(-1);assert.notEqual(next,old);assert.ok(search.timeMs>0&&search.timeMs<=6000);
    for(let pass=0;pass<10;pass++) {
      const w=f.workers.at(-1),q=w.searches.at(-1);if(!q||q.answered)break;q.answered=true;
      const allowed=q.allowedMoves??q.board.flatMap((v,i)=>v?[]:[i]),index=allowed.includes(113)?113:allowed[0];
      w.emit({type:'move',requestId:q.requestId,result:{index,x:index%15,y:Math.floor(index/15),assessment:{depth:15,bestIndex:index,winRate:.55,mate:null},recommendations:allowed.slice(0,q.multiPV).map(index=>({index,depth:15,winRate:.55}))}});await settled();
    }
    assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length,2);assert.equal(resume.hidden,true);
    document.querySelector('#simpleRestart').click();await settled();const entries=JSON.parse(localStorage.getItem(ARCHIVE_KEY)).entries;assert.equal(entries.length,1);assert.deepEqual(replaySession(entries[0].record).moves,[112,113]);
    assert.equal(entries[0].meta.timeMs,6000);assert.equal(entries[0].meta.mode,'adaptive');assert.equal(savedSession(f).moves.length,0);
  }finally{f.close();}
});
for(const rule of ['freestyle','renju','rif','taraguchi10']) test(`${rule}: deep copilot pause preserves seed, continuation uses adaptive budget and New drops late answers`,async()=>{
  const board=new Uint8Array(225);board[112]=1;const s=new OpeningSession({rule,workflow:'copilot',initialBlackSeat:1,seed:{board,sideToMove:2}});
  const f=await environment('renju.html',{saved:{record:s.record(),perspective:2},holdSearch:true,timeMs:30000});
  try {
    await f.load();await settled();const old=f.workers.at(-1),job=old.searches.at(-1);assert.ok(job.timeMs>0&&job.timeMs<=6000);assert.equal(job.sideToMove,2);
    byText('暂停思考').click();await settled();assert.equal(savedSession(f).events.length,0);assert.equal(savedSession(f).board[112],1);
    old.onmessage({data:{type:'move',requestId:job.requestId,result:{index:113,x:8,y:7}}});await settled();assert.equal(savedSession(f).events.length,0);
    const resume=byText('继续思考');resume.click();await settled();const next=f.workers.at(-1),search=next.searches.at(-1);assert.ok(search.timeMs>0&&search.timeMs<=6000);
    document.querySelector('#simpleRestart').click();await settled();next.onmessage({data:{type:'move',requestId:search.requestId,result:{index:113,x:8,y:7}}});await settled();
    assert.equal(savedSession(f).stage,'setup');assert.equal(savedSession(f).moves.length,0);assert.equal(resume.hidden,true);
  }finally{f.close();}
});
test('history can restore a partial RIF proposal from a different live rule without losing the live game',async()=>{
  const old=new OpeningSession({rule:'rif',workflow:'copilot',initialBlackSeat:1});
  for(const index of [112,97,96,128]){old.apply({type:'stone',index});if(old.decision)old.apply({type:'decision',choice:'keep'});}
  old.apply({type:'offer',index:0});
  const board=new Uint8Array(225);board[112]=1;const current=new OpeningSession({rule:'taraguchi10',workflow:'copilot',initialBlackSeat:0,seed:{board,sideToMove:2}});
  const f=await environment('renju.html',{saved:{record:current.record(),perspective:1},completeAssessment:true});
  try {
    const archive=createGameArchive({storage:localStorage,page:'opening'});archive.begin();archive.capture(old.record());const id=archive.list()[0].id;
    await f.load();await settled();document.querySelector('[aria-controls="simpleQuickTools"]').click();document.querySelector('[data-archive]').click();
    assert.equal(document.querySelector('.app-shell').hidden,true);document.querySelector(`[data-archive-id="${id}"] button`).click();await settled();
    const restored=savedSession(f);assert.deepEqual(restored.record(),old.record());assert.equal(restored.stage,'offer');assert.equal(restored.playerColor,2);
    const entries=JSON.parse(localStorage.getItem(ARCHIVE_KEY)).entries;assert.equal(entries.length,2);assert.ok(entries.some(e=>e.record.rule==='taraguchi10'));
    assert.equal(document.querySelector('.app-shell').hidden,false);assert.equal(document.querySelectorAll('#boardSvg [data-proposal]').length,1);
  }finally{f.close();}
});

for(const page of ['index.html','renju.html']) test(`${page}: reviewing archived games selects their actual model and restores the untouched live game`,async()=>{
  const board=new Uint8Array(225);board[112]=1;
  const current=new OpeningSession({rule:'rif',workflow:'copilot',initialBlackSeat:0,seed:{board,sideToMove:2}});
  const f=await environment(page,{saved:page==='renju.html'?{record:current.record(),perspective:1}:null,holdSearch:true});
  try {
    let record;
    if(page==='renju.html')record=createRecord([0,15,1,16,2,17,3,18,4],1);
    else {
      const old=new OpeningSession({rule:'rif',workflow:'follow',initialBlackSeat:1,seed:{board,sideToMove:2}});
      while(!old.winner)old.apply({type:'stone',index:old.allowedMoves({safe:true})[0]});record=old.record();
    }
    const archive=createGameArchive({storage:localStorage,page:page==='renju.html'?'opening':'freestyle'});archive.begin();archive.capture(record);const id=archive.list()[0].id;
    await f.load();await settled();const before=savedSession(f).record();
    document.querySelector('[data-archive]').click();document.querySelector(`[data-archive-id="${id}"] button`).click();await settled();
    const search=f.workers.at(-1).searches.at(-1);assert.equal(search.rule,page==='renju.html'?'freestyle':'rif');
    assert.equal(document.querySelector('.app-shell').hidden,true);byText('返回结果').click();await settled();
    assert.equal(f.workers.at(-1).initMessage.rule,page==='renju.html'?'rif':'freestyle');
    assert.deepEqual(savedSession(f).record(),before);
    assert.equal(document.querySelector('.app-shell').hidden,false);
  }finally{f.close();}
});
test('restoring archived partial own RIF opening retains the exact planned third stone',async()=>{
  const old=new OpeningSession({rule:'rif',workflow:'copilot',initialBlackSeat:0});
  const book=createOpeningBook({pool:RIF_OPENINGS,random:()=>.8}),plan=book.plan(old);
  for(const index of plan.points.slice(0,2))old.apply({type:'stone',index},{automatic:true});
  const current=new OpeningSession({rule:'rif',workflow:'copilot',initialBlackSeat:null});
  const f=await environment('renju.html',{saved:{record:current.record(),perspective:1}});
  try {
    const archive=createGameArchive({storage:localStorage,page:'opening'});archive.begin();archive.capture(old.record(),{openingPlan:book.snapshot(old)});const id=archive.list()[0].id;
    await f.load();document.querySelector('[data-archive]').click();document.querySelector(`[data-archive-id="${id}"] button`).click();await settled();
    assert.deepEqual(savedSession(f).moves,plan.points);assert.equal(savedSession(f).stage,'swap3');assert.equal(f.workers.length,0);
  }finally{f.close();}
});
for(const page of ['index.html','renju.html'])test(`${page}: selecting adaptive mode keeps explicit recommendations on one-second budget`,async()=>{
 const board=new Uint8Array(225);board[112]=1;const s=new OpeningSession({rule:'renju',workflow:'copilot',initialBlackSeat:0,seed:{board,sideToMove:2}});
 const f=await environment(page,{saved:page==='renju.html'?{record:s.record(),perspective:1}:null,completeAssessment:true});
 try {await f.load();document.querySelector('[data-time="adaptive"]').click();assert.equal(document.querySelector('#timeSelect').value,'adaptive');
  assert.equal(localStorage.getItem('gomoku-thinking-ms'),'adaptive');document.querySelector('#simpleRecommendButton').click();await settled();
  const job=f.workers.at(-1).searches.at(-1);assert.equal(job.timeMs,1000);assert.equal(job.multiPV,2);assert.equal(document.querySelectorAll('dialog[open]').length,0);
 }finally{f.close();}
});
test('Taraguchi hypothetical fifth statistics cannot overwrite the actual rate, and Undo drops a late reply',async()=>{
 const s=new OpeningSession({rule:'taraguchi10',workflow:'copilot',initialBlackSeat:0});
 for(const index of [112,97,96,128]){s.apply({type:'stone',index});if(s.decision)s.apply({type:'decision',choice:'keep'});}
 const f=await environment('renju.html',{saved:{record:s.record(),perspective:1},holdSearch:true,timeMs:'adaptive'});
 try {await f.load();await settled();const w=f.workers.at(-1);
  for(let pass=0;pass<3;pass++){const q=w.searches.at(-1),index=q.allowedMoves[0];
   w.emit({type:'move',requestId:q.requestId,result:{index,x:index%15,y:Math.floor(index/15),assessment:{depth:15,bestIndex:index,winRate:.55,mate:null}}});await settled();}
  const child=w.searches.at(-1);assert.equal(child.sideToMove,2);assert.equal(child.board.filter(Boolean).length,5);
  const before=document.querySelector('#simpleWinRate').textContent;
  w.emit({type:'stats',requestId:child.requestId,sideToMove:2,phase:'search',stats:{assessment:{depth:40,bestIndex:114,winRate:1,mate:'+M20'}}});f.advance(500);await settled();
  assert.equal(document.querySelector('#simpleWinRate').textContent,before);document.querySelector('#undoButton').click();await settled();
  const count=document.querySelectorAll('#boardSvg [data-stone]').length;
  w.onmessage({data:{type:'move',requestId:child.requestId,result:{index:114,x:9,y:7}}});await settled();assert.equal(document.querySelectorAll('#boardSvg [data-stone]').length,count);
 }finally{f.close();}
});
test('adaptive own RIF exchange advice remains a user choice and can be paused before any hypothetical result applies',async()=>{
 const s=new OpeningSession({rule:'rif',workflow:'copilot',initialBlackSeat:1});for(const index of [112,97,96])s.apply({type:'stone',index});assert.equal(s.actor,0);assert.equal(s.stage,'swap3');
 const f=await environment('renju.html',{saved:{record:s.record(),perspective:2},holdSearch:true,timeMs:'adaptive'});
 try {await f.load();await settled();const worker=f.workers.at(-1),q=worker.searches.at(-1);assert.ok(q.timeMs<=6000);assert.equal(byText('暂停思考').hidden,false);
  byText('暂停思考').click();await settled();assert.deepEqual(savedSession(f).record(),s.record());assert.equal(byText('继续思考').hidden,false);
  worker.onmessage({data:{type:'move',requestId:q.requestId,result:{index:113,x:8,y:7}}});await settled();assert.deepEqual(savedSession(f).record(),s.record());
  byText('继续思考').click();await settled();assert.equal(savedSession(f).stage,'swap3');assert.equal(savedSession(f).blackSeat,1);
 }finally{f.close();}
});

for(const rule of ['freestyle','renju','rif','taraguchi10'])test(`${rule}: rotation notifications resize only the frame and preserve game and engine jobs`,async()=>{
 const s=rule==='freestyle'?null:new OpeningSession({rule,workflow:'copilot',initialBlackSeat:null});
 const f=await environment(rule==='freestyle'?'index.html':'renju.html',{saved:s?{record:s.record(),perspective:1}:null});
 try{
  await f.load();await settled();
  const slot=document.querySelector('.board-wrap'),frame=slot.querySelector('.board-frame');
  const observer=f.resizeObservers.find(o=>o.targets.includes(slot));assert.ok(observer);
  assert.equal(f.resizeObservers.length,2,'only the live and custom board slots are observed');
  const svg=document.querySelector('#boardSvg'),original=svg.innerHTML;
  const storageBefore=[...Array(localStorage.length)].map((_,i)=>[localStorage.key(i),localStorage.getItem(localStorage.key(i))]);
  const searchesBefore=f.workers.reduce((n,w)=>n+(w.searches?.length??0),0);
  for(const [width,height,side]of [[390,620,'390px'],[530,280,'280px'],[390,620,'390px']]){
   observer.callback([{target:slot,contentRect:{width,height}}]);assert.equal(frame.style.width,side);
  }
  for(let i=0;i<1000;i++)observer.callback([{target:slot,contentRect:{width:390,height:620}}]);
  assert.equal(svg.innerHTML,original);
  assert.equal(f.workers.reduce((n,w)=>n+(w.searches?.length??0),0),searchesBefore);
  assert.deepEqual([...Array(localStorage.length)].map((_,i)=>[localStorage.key(i),localStorage.getItem(localStorage.key(i))]),storageBefore);
  assert.equal(document.querySelector('.app-shell').style.length,0,'no measured height is fed back into the parent layout');
 }finally{f.close();}
});

for(const rule of ['rif','taraguchi10'])for(const seat of [0,1])test(`${rule}: selecting either opener places center automatically and undo returns to setup`,async()=>{
 const setup=new OpeningSession({rule,workflow:'follow',initialBlackSeat:null});const f=await environment('renju.html',{saved:{record:setup.record(),perspective:1}});
 try{await f.load();document.querySelector(`#simpleOpeningFlow [data-flow-action="start"][data-value="${seat}"]`).click();await settled();
  let s=savedSession(f);assert.deepEqual(s.moves,[112]);assert.equal(s.colors[0],1);assert.equal(s.actors.at(-1),seat);assert.equal(s.stage,rule==='rif'?'w2':'swap1');
  document.querySelector('#simpleUndoButton').click();await settled();s=savedSession(f);assert.equal(s.stage,'setup');assert.deepEqual(s.moves,[]);
 }finally{f.close();}
});
test('restoring a formal opening awaiting its first stone fills center once',async()=>{
 const setup=new OpeningSession({rule:'taraguchi10',workflow:'follow',initialBlackSeat:1});const f=await environment('renju.html',{saved:{record:setup.record(),perspective:2}});
 try{await f.load();await settled();const s=savedSession(f);assert.deepEqual(s.moves,[112]);assert.equal(s.stage,'swap1');assert.equal(s.actors.at(-1),1);assert.equal(s.record().events.filter(e=>e.type==='stone').length,1);}finally{f.close();}
});

test('hint visibility persists, and AI takeover alternates sides and can be paused or returned to the player', async () => {
  const f = await environment('index.html', { holdSearch: true });
  try {
    await f.load(); let w=f.workers.at(-1);
    const find = label => [...document.querySelectorAll('button')].find(b=>b.textContent===label && !b.hidden);
    assert.ok(document.querySelectorAll('#boardSvg .turn-hint').length);
    find('隐藏棋盘提示').click();
    assert.equal(document.querySelectorAll('#boardSvg .turn-hint').length, 0);
    assert.equal(localStorage.getItem('gomoku-show-hints'), 'false');
    find('AI 接管我方').click(); await settled();
    let job=w.searches.at(-1); assert.equal(job.sideToMove,1);
    w.emit({type:'move',requestId:job.requestId,result:{index:112}}); await settled();
    job=w.searches.at(-1); assert.equal(job.sideToMove,2);
    assert.equal(savedSession(f).moves.length,1);
    const pause=find('暂停思考'); assert.ok(pause); pause.click(); await settled();
    w.emit({type:'move',requestId:job.requestId,result:{index:113}}); await settled();
    assert.equal(savedSession(f).moves.length,1);
    find('继续思考').click(); await settled(); w=f.workers.at(-1); job=w.searches.at(-1); assert.equal(job.sideToMove,2);
    w.emit({type:'move',requestId:job.requestId,result:{index:113}}); await settled();
    assert.equal(savedSession(f).moves.length,2); assert.equal(w.searches.at(-1).sideToMove,1);
    find('结束 AI 接管').click(); await settled();
    assert.equal(savedSession(f).moves.length,2);
    clickPoint(f,114); await settled(); assert.equal(savedSession(f).moves.length,3);
    find('显示棋盘提示').click(); assert.equal(localStorage.getItem('gomoku-show-hints'),'true');
  } finally { f.close(); }
});

test('AI takeover completes formal opening decisions without manual input', async () => {
  for (const rule of ['rif','taraguchi10']) {
    const setup=new OpeningSession({rule,workflow:'duel',initialBlackSeat:null});
    const f=await environment('renju.html',{saved:{record:setup.record(),perspective:1},completeAssessment:true});
    try {
      await f.load();
      document.querySelector('#simpleOpeningFlow [data-flow-action="start"][data-value="0"]').click(); await settled();
      const start=[...document.querySelectorAll('button')].find(b=>b.textContent==='AI 接管我方' && !b.hidden); assert.ok(start); start.click();
      for(let i=0;i<100 && savedSession(f).moves.length<7;i++)await settled();
      const s=savedSession(f); assert.ok(s.moves.length>=7 || s.winner, `${rule}: ${s.stage} ${s.moves.length}`);
      assert.ok(s.events.some(e=>e.type==='decision' && e.automatic));
      if(rule==='rif') assert.ok(s.events.some(e=>e.type==='select' && e.automatic));
      const stop=[...document.querySelectorAll('button')].find(b=>b.textContent==='结束 AI 接管'&&!b.hidden); stop?.click();
    } finally { f.close(); }
  }
});

for (const timeMs of [100,500]) test('fast '+timeMs+'ms settings restore and drive both sides of AI takeover', async () => {
  const f=await environment('index.html',{timeMs,holdSearch:true});
  try {
    await f.load();
    assert.equal(document.querySelector('#timeSelect').value,String(timeMs));
    const toggle=document.querySelector('[aria-controls="simpleQuickTools"]'); toggle.click();
    const option=document.querySelector('[data-time="'+timeMs+'"]'); assert.ok(option); assert.equal(option.getAttribute('aria-checked'),'true');
    option.click(); assert.equal(localStorage.getItem('gomoku-thinking-ms'),String(timeMs));
    const entry=[...document.querySelectorAll('button')].find(b=>b.textContent==='AI 接管我方'&&!b.hidden); entry.click(); await settled();
    const worker=f.workers.at(-1); let job=worker.searches.at(-1);
    assert.equal(job.timeMs,timeMs); assert.equal(job.sideToMove,1);
    worker.emit({type:'move',requestId:job.requestId,result:{index:112}}); await settled();
    job=worker.searches.at(-1); assert.equal(job.timeMs,timeMs); assert.equal(job.sideToMove,2);
    assert.equal(savedSession(f).moves.length,1);
  } finally { f.close(); }
});

test('spectator settings apply per color, single-step pauses, pacing waits, and background stops play', async () => {
 const f=await environment('index.html',{holdSearch:true});
 try {
  await f.load();
  const button=label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label&&!b.hidden);
  button('AI 接管我方').click();await settled();button('暂停思考').click();await settled();
  const step=document.querySelector('#simpleStatusRow [data-step]');assert.equal(step.hidden,false);
  const panel=[...document.querySelectorAll('.spectator-settings')].find(x=>!x.hidden);
  for(const [key,value] of [['black','100'],['white','500'],['delay','500']]) {
   const input=panel.querySelector('[data-spectator="'+key+'"]');input.value=value;input.dispatchEvent(new f.dom.window.Event('change'));
  }
  step.focus();step.click();await settled();assert.equal(step.hidden,true);
  assert.equal(document.activeElement.parentElement.id,'simpleStatusRow');assert.equal(document.activeElement.textContent,'暂停思考');
  let w=f.workers.at(-1),q=w.searches.at(-1);assert.equal(q.sideToMove,1);assert.equal(q.timeMs,100);
  w.emit({type:'move',requestId:q.requestId,result:{index:112}});await settled();
  assert.equal(savedSession(f).moves.length,1);assert.equal(button('继续思考').hidden,false);
  step.click();await settled();q=w.searches.at(-1);assert.equal(q.sideToMove,2);assert.equal(q.timeMs,500);
  w.emit({type:'move',requestId:q.requestId,result:{index:113}});await settled();assert.equal(savedSession(f).moves.length,2);
  button('继续思考').click();await settled();q=w.searches.at(-1);assert.equal(q.sideToMove,1);
  w.emit({type:'move',requestId:q.requestId,result:{index:114}});await settled();const count=w.searches.length;assert.equal(savedSession(f).moves.length,3);
  f.advance(499);await settled();assert.equal(w.searches.length,count);
  f.advance(1);await settled();assert.equal(w.searches.length,count+1);q=w.searches.at(-1);assert.equal(q.sideToMove,2);
  Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new f.dom.window.Event('visibilitychange'));await settled();
  w.emit({type:'move',requestId:q.requestId,result:{index:115}});await settled();assert.equal(savedSession(f).moves.length,3);
  assert.equal(button('继续思考').hidden,false);
 } finally { f.close(); }
});

test('spectator keyboard controls pause and step without capturing text input',async()=>{
 const f=await environment('index.html',{holdSearch:true});
 try {
  await f.load();const find=t=>[...document.querySelectorAll('button')].find(b=>b.textContent===t&&!b.hidden);
  find('AI 接管我方').click();await settled();const first=f.workers.at(-1);
  document.querySelector('#boardSvg').dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true}));await settled();
  assert.ok(find('继续思考'));const count=f.workers.length;
  document.querySelector('#timeSelect').dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true}));await settled();
  assert.equal(f.workers.length,count);assert.ok(find('继续思考'));
  document.querySelector('#boardSvg').dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));await settled();
  const worker=f.workers.at(-1),q=worker.searches.at(-1);assert.notEqual(worker,first);
  worker.emit({type:'move',requestId:q.requestId,result:{index:112}});await settled();assert.equal(savedSession(f).moves.length,1);assert.ok(find('继续思考'));
 } finally { f.close(); }
});

test('hidden hints reduce background and automatic searches to one line without disabling explicit suggestions',async()=>{
 const f=await environment('index.html',{holdSearch:true});
 try{
  f.dom.window.localStorage.setItem('gomoku-show-hints','false');await f.load();
  const w=f.workers.at(-1);assert.equal(w.ponderJob.multiPV,1);assert.equal(document.querySelectorAll('#boardSvg .turn-hint').length,0);
  clickPoint(f,112);await settled();assert.equal(w.searches.at(-1).multiPV,1);
 }finally{f.close();}
});

test('a fixed-time reply can be paused without undoing the human move, then continued once', async () => {
  const f = await environment('index.html', { holdSearch: true, timeMs: 5000 });
  try {
    await f.load(); clickPoint(f, 112); await settled();
    const worker = f.workers.at(-1), reply = worker.searches.at(-1);
    const pause = [...document.querySelectorAll('#simpleStatusRow button')].find(button => button.textContent === '暂停思考');
    assert.equal(pause.hidden, false); pause.click(); await settled();
    assert.equal(pause.textContent, '继续思考');
    for (const selector of ['#openingFlow h2', '#simpleOpeningFlow h2']) assert.equal(document.querySelector(selector).textContent, '思考已暂停');
    worker.emit({ type: 'move', requestId: reply.requestId, result: { index: 113 } }); await settled();
    assert.deepEqual(savedSession(f).moves, [112]);
    pause.click(); await settled();
    const resumed = f.workers.at(-1), job = resumed.searches.at(-1);
    assert.equal(job.timeMs, 5000); assert.equal(job.sideToMove, 2);
    resumed.emit({ type: 'move', requestId: job.requestId, result: { index: 113 } }); await settled();
    assert.deepEqual(savedSession(f).moves, [112, 113]); assert.equal(pause.hidden, true);
  } finally { f.close(); }
});

test('turning off background thinking stops it immediately and applies to fresh positions', async () => {
  const session = new OpeningSession({ rule: 'freestyle', workflow: 'follow', initialBlackSeat: 0 });
  session.apply({ type: 'stone', index: 112 });
  const f = await environment('index.html', { saved: { record: session.record(), perspective: 1 }, holdSearch: true });
  try {
    await f.load(); const worker = f.workers.at(-1), first = worker.ponderJob;
    assert.ok(first); assert.equal(first.sideToMove, 2);
    const toggle = document.querySelector('#ponderToggle');
    toggle.checked = false; toggle.dispatchEvent(new f.dom.window.Event('change')); await settled();
    assert.equal(worker.last.type, 'stop-ponder');
    clickPoint(f, 97); await settled(); assert.equal(worker.ponderJob, first);
    document.querySelector('#simpleRecommendButton').click(); await settled(); assert.equal(worker.searches.at(-1).sideToMove, 1);
    document.querySelector('#simpleRecommendButton').click(); await settled();
    toggle.checked = true; toggle.dispatchEvent(new f.dom.window.Event('change')); await settled();
    assert.equal(f.workers.at(-1).ponderJob.sideToMove, 1);
  } finally { f.close(); }
});

test('cancel recommendation rejects a late result and preserves the current board hints', async () => {
  const f = await environment('index.html', { holdSearch: true });
  try {
    await f.load(); const button = document.querySelector('#simpleRecommendButton');
    const hints = () => [...document.querySelectorAll('#boardSvg .turn-hint')].map(node => hintDetails(node).index);
    const initial = hints(); assert.equal(initial.length, 3);
    button.click(); await settled(); const worker = f.workers.at(-1), job = worker.searches.at(-1);
    assert.equal(button.getAttribute('aria-label'), '取消推荐'); assert.equal(button.disabled, false);
    button.click(); await settled();
    worker.emit({ type: 'move', requestId: job.requestId, result: { index: 113, recommendations: [{ index: 113 }] } }); await settled();
    assert.equal(button.getAttribute('aria-label'), '推荐'); assert.deepEqual(hints(), initial);
    assert.deepEqual(savedSession(f).moves, []); assert.equal(document.querySelector('#recommendationLegend').hidden, true);
  } finally { f.close(); }
});

test('spectator settings persist and invalid saved values safely fall back',async()=>{
 const f=await environment('index.html',{holdSearch:true});
 try{
  localStorage.setItem('gomoku-spectator-settings',JSON.stringify({black:'100',white:'invalid',delay:'500'}));await f.load();
  [...document.querySelectorAll('button')].find(b=>b.textContent==='AI 接管我方'&&!b.hidden).click();await settled();
  const panel=[...document.querySelectorAll('.spectator-settings')].find(x=>!x.hidden);
  assert.equal(panel.querySelector('[data-spectator="black"]').value,'100');
  assert.equal(panel.querySelector('[data-spectator="white"]').value,'shared');
  assert.equal(panel.querySelector('[data-spectator="delay"]').value,'500');
  const input=panel.querySelector('[data-spectator="white"]');input.value='500';input.dispatchEvent(new f.dom.window.Event('change'));
  assert.deepEqual(JSON.parse(localStorage.getItem('gomoku-spectator-settings')),{black:'100',white:'500',delay:'500'});
 }finally{f.close();}
});

test('spectator pacing reports waiting and cancels pending continuation on pause',async()=>{
 const f=await environment('index.html',{holdSearch:true});
 try {
  localStorage.setItem('gomoku-spectator-settings',JSON.stringify({delay:'500'}));await f.load();
  const find=t=>[...document.querySelectorAll('button')].find(b=>b.textContent===t&&!b.hidden);
  find('AI 接管我方').click();await settled();const w=f.workers.at(-1),q=w.searches.at(-1);
  w.emit({type:'move',requestId:q.requestId,result:{index:112}});await settled();
  assert.match(document.querySelector('#stateText').textContent,/等待下一步/);
  find('暂停思考').click();const searches=w.searches.length;f.advance(500);await settled();
  assert.equal(w.searches.length,searches);assert.equal(savedSession(f).moves.length,1);
 }finally{f.close();}
});

test('automatically chosen fifth candidate receives normal stone sound and answer marker',async()=>{
 const s=new OpeningSession({rule:'rif',workflow:'duel',initialBlackSeat:0});
 for(const index of [112,97,96])s.apply({type:'stone',index});
 s.apply({type:'decision',choice:'keep'});s.apply({type:'stone',index:128});
 const candidates=distinctCandidates(s.board,s.allowedMoves({safe:true})).slice(0,2);
 for(const index of candidates)s.apply({type:'offer',index});
 const f=await environment('renju.html',{saved:{record:s.record(),perspective:1},holdSearch:true});
 const old=Object.getOwnPropertyDescriptor(globalThis,'AudioContext');let plays=0;
 class AudioFixture { constructor(){this.state='running';this.currentTime=0;this.sampleRate=8000;this.destination={};}
  createGain(){return {gain:{value:0,setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}};}
  createBuffer(){return {getChannelData:()=>new Float32Array(440)};}
  createBufferSource(){return {connect(){},start(){plays++},stop(){}};}
  createBiquadFilter(){return {frequency:{value:0},Q:{value:0},connect(){}};}
  createOscillator(){return {frequency:{value:0},connect(){},start(){},stop(){}};}
 }
 Object.defineProperty(globalThis,'AudioContext',{value:AudioFixture,configurable:true});
 try{
  localStorage.setItem('gomoku-sound','true');await f.load();const w=f.workers.at(-1);
  for(let i=0;i<2;i++){const q=w.searches.at(-1),index=q.allowedMoves?.[0]??q.board.findIndex(v=>!v);w.emit({type:'move',requestId:q.requestId,result:{index,assessment:{depth:12,bestIndex:index,winRate:.55,evaluation:20,mate:null}}});await settled();}
  const record=savedSession(f);assert.equal(record.events.at(-1).type,'select');assert.ok(plays>0);
  assert.ok(document.querySelector('#boardSvg [data-answer="'+record.lastMove+'"]'));
 }finally{old?Object.defineProperty(globalThis,'AudioContext',old):delete globalThis.AudioContext;f.close();}
});

test('closing the full menu with Escape keeps the active AI search and restores focus',async()=>{
 const f=await environment('index.html',{holdSearch:true});
 try{
  await f.load();clickPoint(f,112);await settled();const worker=f.workers.at(-1),q=worker.searches.at(-1);
  const menu=document.querySelector('#recordMenu'),summary=menu.querySelector('summary');summary.click();assert.equal(menu.open,true);
  summary.dispatchEvent(new f.dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(menu.open,false);assert.equal(document.activeElement,summary);assert.equal(worker.dead,false);
  worker.emit({type:'move',requestId:q.requestId,result:{index:113}});await settled();
  assert.equal(savedSession(f).moves.length,2);
 }finally{f.close();}
});
