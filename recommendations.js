import { SIZE, validIndex, hasFive } from "./game-rules.js";
import { moveVerdict } from "./renju-rules.js";

// Only completed MultiPV batches at one depth are comparable. Never combine a
// new first PV with the previous iteration's second PV or use a reply as rank 2.
export class RecommendationCollector {
  constructor(count = 2, rule = "freestyle") { this.count = count; this.rule = rule; this.frame = null; this.batch = []; this.completed = []; }

  read(line) {
    const text = line.trim();
    const start = /^INFO PV (\d+)$/.exec(text);
    if (start) { this.frame = { pv: Number(start[1]) }; return; }
    if (!this.frame) return;
    const stat = /^INFO (NUMPV|DEPTH|EVAL|WINRATE) (.+)$/.exec(text);
    if (stat) {
      if (stat[1] === "EVAL") {
        const mate = /^([+-]?)M(\d+)$/.exec(stat[2]);
        this.frame.score = mate ? (mate[1] === "-" ? -1 : 1) * (30000 - Number(mate[2])) : Number(stat[2]);
      } else this.frame[{ DEPTH: "depth", NUMPV: "count", WINRATE: "winRate" }[stat[1]]] = Number(stat[2]);
      return;
    }
    const bestline = /^INFO BESTLINE (\d+),(\d+)(?:\s|$)/.exec(text);
    if (bestline) {
      const x = Number(bestline[1]), y = Number(bestline[2]);
      this.frame.index = x < SIZE && y < SIZE ? y * SIZE + x : -1;
      return;
    }
    if (text !== "INFO PV DONE") return;
    const frame = this.frame;
    this.frame = null;
    if (frame.pv === 0) this.batch = [];
    if (!Number.isInteger(frame.depth) || !Number.isFinite(frame.score)) return;
    if (frame.pv !== this.batch.length || (this.batch.length && this.batch[0].depth !== frame.depth)) return;
    this.batch.push(frame);
    if (this.batch.length === frame.count) this.completed = this.batch.map(entry => ({ ...entry }));
  }

  finish(board, bestIndex, sideToMove, allowedMoves) {
    // Rapfi's direct-win shortcut prints no PV. Enumerate actual winning moves
    // with the shared rules, keeping its chosen winning point first.
    const winning = [];
    const copy = Uint8Array.from(board);
    for (let index = 0; index < copy.length; index += 1) {
      if (copy[index] || (allowedMoves && !allowedMoves.includes(index))) continue;
      if (this.rule !== "freestyle") { if (moveVerdict(copy, index, sideToMove, this.rule).winner === sideToMove) winning.push(index); }
      else { copy[index] = sideToMove; if (hasFive(copy, index % SIZE, Math.floor(index / SIZE), sideToMove)) winning.push(index); copy[index] = 0; }
    }
    let indices;
    if (winning.length) {
      if (!winning.includes(bestIndex)) throw new Error("引擎返回无效推荐落点");
      indices = [bestIndex, ...winning.filter(index => index !== bestIndex)];
    }
    else if (this.completed.length) indices = [...this.completed].sort((a, b) => b.score - a.score || a.pv - b.pv).map(entry => entry.index);
    else indices = [bestIndex];
    const selected = indices.slice(0, this.count);
    if (new Set(selected).size !== selected.length || selected.some(index => !validIndex(index) || board[index])) {
      throw new Error("引擎返回无效推荐落点");
    }
    return selected.map((index, rank) => {
      const frame = !winning.length ? this.completed.find(entry => entry.index === index) : null;
      return { index, x: index % SIZE, y: Math.floor(index / SIZE), rank: rank + 1,
        ...(this.count > 2 && frame ? frame : {}),
        ...(frame ? { score: frame.score, depth: frame.depth } : {}),
        ...(frame && Number.isFinite(frame.winRate) && frame.winRate >= 0 && frame.winRate <= 1 ? { winRate: frame.winRate } : {}) };
    });
  }
}

