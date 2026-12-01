import { SIZE, validatePosition, validIndex } from "./game-rules.js";
import { createEngineWorker, requiresLocalCoordinates } from "./remote-engine.js";

export const ENGINE_BASE = new URL("./engine/rapfi-250615/", import.meta.url);
export const MEMORY_BYTES = 256 * 1024 * 1024;
const SIMD_PROBE = new Uint8Array([0,97,115,109,1,0,0,0,1,4,1,96,0,0,3,2,1,0,10,9,1,7,0,65,0,253,15,26,11]);

export function detectCapabilities(scope = globalThis) {
  const simd = scope.WebAssembly?.validate(SIMD_PROBE) ?? false;
  let multi = false;
  if (scope.crossOriginIsolated && typeof scope.SharedArrayBuffer === "function") {
    try { multi = new scope.WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer instanceof scope.SharedArrayBuffer; } catch { /* single-thread build remains available */ }
  }
  const cores = scope.navigator?.hardwareConcurrency ?? 2;
  return { simd, multi, threads: multi ? Math.max(1, Math.min(4, cores - 1)) : 1 };
}

export function selectVariant({ simd, multi }) {
  return `rapfi-${multi ? "multi" : "single"}${simd ? "-simd128" : ""}`;
}

function aborted() { return new DOMException("搜索已取消", "AbortError"); }

export class GomokuEngine {
  constructor({ rule = "freestyle", onState = () => {}, onStats = () => {}, onPonderSlice, workerFactory, capabilities, variant, threads } = {}) {
    this.rule = rule;
    this.onState = onState;
    this.onStats = onStats;
    this.onPonderSlice = onPonderSlice;
    this.workerFactory = workerFactory ?? (() => createEngineWorker(new URL("./engine.worker.js?v=42", import.meta.url)));
    this.capabilities = capabilities ?? detectCapabilities();
    this.variant = variant ?? selectVariant(this.capabilities);
    this.threads = this.variant.includes("multi") ? Math.max(1, Math.min(4, threads ?? this.capabilities.threads)) : 1;
    this.worker = null;
    this.generation = 0;
    this.pending = null;
    this.ready = false;
    this.initPromise = null;
    this.pondering = null;
    this.ponderSerial = 0;
  }

  init() {
    if (this.initPromise) return this.initPromise;
    this.onState({ state: "loading" });
    const generation = ++this.generation;
    let resolve;
    this.initPromise = new Promise((resolveInit, rejectInit) => {
      resolve = resolveInit;
      this.initReject = rejectInit;
    });
    const initialization = this.initPromise;
    this.initTimer = setTimeout(() => this.fail(new Error("引擎加载超时，请重试")), 60_000);
    try {
      const worker = this.workerFactory();
      this.worker = worker;
      const requireCoordinates = requiresLocalCoordinates(worker);
      const receiveMessage = ({ data }) => {
        if (generation !== this.generation || worker !== this.worker) return;
        if (data.type === "ready") {
          if (data.backend === "remote-native-avx2") { this.variant = data.backend; this.threads = data.threads; }
          clearTimeout(this.initTimer);
          this.ready = true;
          this.initReject = null;
          this.onState({ state: "ready", variant: this.variant, threads: this.threads });
          resolve({ variant: this.variant, threads: this.threads });
        } else if (data.type === "ponder-slice") {
          this.onPonderSlice?.(data.result);
        } else if (data.type === "loading") {
          this.onState({ state: "loading", progress: data.progress });
        } else if (data.type === "error") {
          if (data.requestId != null && data.requestId !== this.pending?.requestId
            && data.requestId !== this.pondering?.requestId) return;
          this.fail(new Error(data.message || "引擎暂不可用"));
        } else if (data.type === "stats" && data.phase === "ponder") {
          if (data.requestId !== this.pondering?.requestId || this.pending) return;
          this.pondering.stats = { ...this.pondering.stats, ...data.stats };
          this.onStats({ phase: "ponder", requestId: data.requestId,
            sideToMove: this.pondering.sideToMove, sliceComplete: Boolean(data.sliceComplete), stats: { ...this.pondering.stats } });
        } else if (this.pending && data.requestId === this.pending.requestId) {
          if (data.type === "stats") {
            this.pending.stats = { ...this.pending.stats, ...data.stats };
            this.onStats({ phase: "search", requestId: data.requestId,
              sideToMove: this.pending.sideToMove, stats: { ...this.pending.stats } });
          }
          if (data.type === "move") {
            const pending = this.pending;
            const result = data.result;
            const isAllowed = index => validIndex(index) && pending.board[index] === 0
              && (!pending.allowedMoves || pending.allowedMoves.has(index));
            // Optional coordinates must describe the same point as the index.
            const consistent = move => (move.x === undefined || move.x === move.index % SIZE)
              && (move.y === undefined || move.y === Math.floor(move.index / SIZE));
            if (!result || !isAllowed(result.index) || !consistent(result)
              || (requireCoordinates && (!Number.isInteger(result.x) || !Number.isInteger(result.y)))) {
              this.fail(new Error("引擎返回了无效落点"));
              return;
            }
            if ((pending.multiPV === 2 || result.recommendations !== undefined) && (!Array.isArray(result.recommendations)
              || result.recommendations.length < 1 || result.recommendations.length > pending.multiPV
              || result.recommendations.some(move => !move || !isAllowed(move.index) || !consistent(move))
              || new Set(result.recommendations.map(move => move.index)).size !== result.recommendations.length)) {
              this.fail(new Error("引擎返回了无效推荐落点"));
              return;
            }
            clearTimeout(pending.timer);
            this.pending = null;
            this.onState({ state: "ready", variant: this.variant, threads: this.threads });
            pending.resolve({ ...pending.stats, ...result, requestId: data.requestId });
          }
        }
      };
      // Native workers and remote transports use independent listeners, leaving
      // the replaceable onmessage slot separate from the engine receiver.
      if (typeof worker.addEventListener === "function") worker.addEventListener("message", receiveMessage);
      else worker.onmessage = receiveMessage; // compatibility with worker-shaped test/custom factories
      worker.onerror = () => { if (generation === this.generation) this.fail(new Error("引擎运行失败，请重试")); };
      worker.postMessage({ type: "init", baseURL: ENGINE_BASE.href, variant: this.variant,
        rule: this.rule, modelURL: new URL("./engine/renju-250615/", import.meta.url).href,
        threads: this.threads, memoryBytes: MEMORY_BYTES, reportSlices: Boolean(this.onPonderSlice) });
    } catch (error) { this.fail(error); }
    return initialization;
  }

  async search({ board, sideToMove, timeMs = 10_000, requestId, multiPV = 1, allowSetup = false, allowedMoves, balance = false }) {
    validatePosition(board, sideToMove, { allowSetup });
    if (!Number.isInteger(multiPV) || multiPV < 1 || multiPV > 32) throw new Error("推荐数量无效");
    if (allowedMoves && (!Array.isArray(allowedMoves) || !allowedMoves.length || allowedMoves.some(i => !validIndex(i) || board[i]))) throw new Error("搜索范围无效");
    if (!Number.isInteger(timeMs) || timeMs < 1 || timeMs > 30_000) throw new Error("思考时间无效");
    if (!Number.isSafeInteger(requestId) || requestId < 0) throw new Error("请求编号无效");
    this.stopPonder();
    const copy = Array.from(board);
    const allowed = allowedMoves ? Array.from(allowedMoves) : undefined;
    const ready = this.init();
    const generation = this.generation;
    await ready;
    if (generation !== this.generation) throw aborted();
    if (this.pending) throw new Error("已有搜索正在进行");
    return new Promise((resolve, reject) => {
      // A remote turn may first send stop-ponder over the network. Keep the
      // native search budget unchanged while allowing transport to complete.
      const graceMs = this.variant === "remote-native-avx2" ? 15000 : 3000;
      const timer = setTimeout(() => this.fail(new Error("引擎未能按时返回，请重试")), timeMs + graceMs);
      // Keep validation independent of a transport that modifies its message.
      this.pending = { requestId, board: copy.slice(), allowedMoves: allowed ? new Set(allowed) : null, sideToMove, multiPV, resolve, reject, timer, stats: {} };
      this.onState({ state: "thinking" });
      try { this.worker.postMessage({ type: "search", board: copy, sideToMove, timeMs, requestId, multiPV, allowSetup, allowedMoves: allowed, balance, rule: this.rule }); }
      catch (error) { this.fail(error); }
    });
  }

  async ponder({ board, sideToMove, requestId, allowSetup = false, multiPV = 1, sliceMs, allowedMoves, balance = false }) {
    validatePosition(board, sideToMove, { allowSetup });
    if (!Number.isInteger(multiPV) || multiPV < 1 || multiPV > 32) throw new Error("推荐数量无效");
    if (sliceMs !== undefined && (!Number.isInteger(sliceMs) || sliceMs < 100 || sliceMs > 1000)) throw new Error("后台分析时间无效");
    if (allowedMoves && (!Array.isArray(allowedMoves) || !allowedMoves.length || allowedMoves.some(i => !validIndex(i) || board[i]))) throw new Error("搜索范围无效");
    if (!Number.isSafeInteger(requestId) || requestId < 0) throw new Error("请求编号无效");
    this.stopPonder();
    const serial = this.ponderSerial;
    const copy = Array.from(board);
    const ready = this.init();
    const generation = this.generation;
    await ready;
    if (generation !== this.generation || serial !== this.ponderSerial) throw aborted();
    if (this.pending) throw new Error("已有搜索正在进行");
    this.pondering = { requestId, sideToMove, stats: {} };
    try {
      this.worker.postMessage({ type: "ponder", board: copy, sideToMove, requestId, allowSetup, multiPV, sliceMs, allowedMoves, balance, rule: this.rule });
      this.onState({ state: "ready", pondering: true, variant: this.variant, threads: this.threads });
    } catch (error) { this.fail(error); throw error; }
  }

  stopPonder() {
    this.ponderSerial += 1;
    if (!this.pondering) return;
    this.pondering = null;
    try { this.worker?.postMessage({ type: "stop-ponder" }); }
    catch (error) { this.fail(error); return; }
    if (this.ready && !this.pending) this.onState({ state: "ready", pondering: false,
      variant: this.variant, threads: this.threads });
  }

  reset(error = aborted()) {
    this.generation += 1;
    this.ponderSerial += 1;
    this.pondering = null;
    clearTimeout(this.initTimer);
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.initReject?.(error);
    this.initReject = null;
    this.initPromise = null;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(error);
      this.pending = null;
    }
  }

  cancel() {
    if (this.pending || this.pondering || (this.worker && !this.ready)) {
      this.reset();
      this.onState({ state: "idle" });
    }
  }

  fail(error) {
    this.reset(error);
    this.onState({ state: "error", message: error.message });
  }

  dispose() { this.reset(); }
}
