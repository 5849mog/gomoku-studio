import { OpeningSession, replaySession, RULES, colorName, coordinate, canManualTurn, isAutomaticTurn, isLocalMatch } from "./opening-session.js";
import { forcedOpeningMove } from "./forced-opening.js";
import { openingFlow, openingMarks, chosenProposal } from "./opening-flow.js";
import { moveVerdict } from "./renju-rules.js";
import { adviseOpening } from "./opening-advisor.js";
import { createOpeningBook } from "./opening-book.js";
import { RIF_OPENINGS } from "./rif-opening-pool.js";
import { createOpeningDialogs } from "./opening-guide.js";
import { boardKeyboardIndex, boardPoint, createBoardView } from "./board-view.js";
import { createBoardLoupe } from "./board-loupe.js";
import { GomokuEngine } from "./engine.js?v=42";
import { PositionAnalysis, describePosition } from "./position-analysis.js";
import { createAnalysisView, renderSimpleWinRate } from "./analysis-view.js";
import { setupMatchInspector } from "./match-inspector.js";
import { setupPositionLinks } from "./position-link-ui.js";
import { describeSearch } from "./search-info.js";
import { setupCustomUi } from "./setup-ui.js";
import { setupDisplayModes } from "./display-modes.js";
import { setupGameEnhancements } from "./game-enhancements.js";
import { setupAppUpdates, createSafeUpdateGate } from "./app-update.js";
import { THINKING_VALUES, SPECTATOR_DELAYS } from "./thinking-options.js";
import { setupBoardFacts } from "./board-facts.js";
import { setupBoardAppearance } from "./board-preferences.js";
import { setupReleaseNotes } from "./release-notes.js";
import { endgameEstimate, immediateEnding, tacticalPosition, explainMove, forcedReplyEnding } from "./endgame-estimate.js";
import { setupRecordUi } from "./record-ui.js";
import { sessionFromRecord, loadSessionRecord } from "./session-records.js";
import { createScheduledTask } from "./ui-scheduler.js";
import { createGameArchive, takeArchiveRestore } from "./game-archive.js";
import { thinkingSettings, ADAPTIVE_MODE } from "./adaptive-search.js";
import { adviseAdaptiveOpening } from "./adaptive-opening.js";
import { APP_VERSION } from "./app-release.js";
import { TurnHints, HINT_COUNT, HINT_SLICE_MS } from "./turn-hints.js";
import { createSoundFeedback } from "./sound.js";
import { createGameMotion } from "./game-motion.js";
import { migratePublishedStorage } from "./site-storage.js";
import { createInputPolicy } from "./input-policy.js";
let siteMigration = null;
try { siteMigration = migratePublishedStorage(localStorage); }
catch { siteMigration = "storage-failed"; }
const $ = selector => document.querySelector(selector), svg = $("#boardSvg"), view = createBoardView(svg);
const inputPolicy = createInputPolicy();
const inputNotice = "未执行模拟输入；如需辅助设备，请在设置中开启辅助输入兼容。";
const loupe = createBoardLoupe(svg);
const motion = createGameMotion({ root: document.documentElement, board: svg, status: $("#stateText"), frame: svg.closest(".board-frame"), notice: $("#gameNotice") });
const sound = createSoundFeedback({ storage: localStorage });
const STORAGE = `gomoku-opening:${new URL("./", import.meta.url).pathname}:v1`;
const openingBook = createOpeningBook({ pool: RIF_OPENINGS, storageKey: `${STORAGE}:variety`,
  storage: { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) } });
let session = new OpeningSession({ rule: document.body.dataset.defaultRule || "rif", workflow: document.body.dataset.defaultWorkflow || "copilot", initialBlackSeat: document.body.dataset.defaultWorkflow === "duel" ? 0 : null }), perspective = 1, state = "idle", serial = 0, requestId = 0;
let busy = false, modal = false, advice = null, stats = null, statsColor = 1, pondering = false, migratedFrom = null;
// Auto-apply only during an untouched launch. Once a person interacts, keep
// the page stable until they reopen it or explicitly choose to update.
let updateLaunchUntouched = true, updateLoadSafe = true;
for (const type of ["pointerdown", "keydown", "touchstart", "input", "change"]) document.addEventListener(type, () => { updateLaunchUntouched = false; }, { capture: true, passive: true });
let pending = -1, hover = -1, keyboard = 112, pointerType = "mouse", display, warningTimer, saveFailed = false, restoredAnalysis;
let keyboardActive = false, appearance, boardContact;
let immediate = null, emptyCount = 225, tactics = null, note = null, defense = -1, tacticalMarkers = [];
const previewReasons = new Map();
let forbiddenInput = null, enhancements, boardFacts, inspector, backgroundPosition, restartRequested = false;
let searchStarted = null, turnTimer = null, pauseReason = "";
let paused=false, adaptiveThinking=false, deepPhase="", lastAdaptive=null, deepRoot=true, boardMotion="auto", selfPlay=false, showHints=true;
try { showHints = localStorage.getItem("gomoku-show-hints") !== "false"; } catch {}
const automaticTurn = () => isAutomaticTurn(session) || (selfPlay && session.workflow === "duel" && !session.winner && session.stage !== "setup");
const canPauseThinking = () => !modal && !paused && !session.winner && state !== "error"
  && (selfPlay || adaptiveThinking || automaticTurn());
let selfPlayTimer=null, singleStep=false;
const spectator={ black:"shared", white:"shared", delay:"0" };
const spectatorOptions = { black: ["shared", ...THINKING_VALUES], white: ["shared", ...THINKING_VALUES], delay: SPECTATOR_DELAYS.map(([value]) => String(value)) };
try {
  const saved=JSON.parse(localStorage.getItem("gomoku-spectator-settings") || "{}");
  for(const key of Object.keys(spectator)) if(spectatorOptions[key].includes(saved?.[key])) spectator[key]=saved[key];
} catch { /* Invalid or unavailable preferences use the defaults. */ }
function cancelSelfPlayTimer(){ if(selfPlayTimer!==null)clearTimeout(selfPlayTimer); selfPlayTimer=null; }
const hints = new TurnHints(); let hintsStamp = "";
const hintUpdates = createScheduledTask(() => render(), 100);
const archive=createGameArchive({storage:{getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)},page:"opening"});
const analysis = new PositionAnalysis(), analysisView = createAnalysisView($("#positionAnalysis"));
const statsUpdates = createScheduledTask(renderAnalysis, 100);
const analysisUpdates = createScheduledTask(persist, 500);
function notify(message, error = false) {
  clearTimeout(warningTimer); $("#gameNotice").textContent = message; $("#gameNotice").classList.toggle("error", error); $("#gameNotice").hidden = false;
  motion.announce(); warningTimer = setTimeout(() => { $("#gameNotice").hidden = true; }, error ? 7000 : 4500);
}
if (siteMigration === "archive-full") notify("最近对局已满，其余记录可在旧网址备份页下载。");
if (siteMigration === "storage-failed") notify("旧棋局暂时无法转入新网址，可从旧网址备份页下载。", true);
try {
  const loaded = loadSessionRecord(localStorage, STORAGE), saved = loaded.saved;
  migratedFrom = loaded.sourceRecord;
  if (loaded.backups.length) {
    const backup = createGameArchive({ storage: localStorage, page: "legacy-migration" });
    for (const record of loaded.backups) if (JSON.stringify(record) !== JSON.stringify(saved?.record) && !backup.list().some(entry => JSON.stringify(entry.record) === JSON.stringify(record))) { backup.begin(); backup.capture(record); }
  }
  if (saved) {
    session = replaySession(saved.record); openingBook.restore(session, saved.openingPlan);
    perspective = [1, 2].includes(saved.perspective) ? saved.perspective : 1; restoredAnalysis = saved.analysis;
    if (!session.winner && session.stage !== "setup") {
      selfPlay = session.workflow === "duel" && saved.runState === "spectator";
      paused = selfPlay || saved.runState === "paused" && (isAutomaticTurn(session) || session.workflow === "copilot" && session.decision);
      if (paused) pauseReason = "已恢复上次棋局";
    }
  }
  if (loaded.error) { updateLoadSafe = false; notify(loaded.error, true); }
  const storedTime=localStorage.getItem("gomoku-thinking-ms"), time=storedTime==="30000"?ADAPTIVE_MODE:storedTime; if (THINKING_VALUES.includes(time)) $("#timeSelect").value = time;
  $("#ponderToggle").checked = localStorage.getItem("gomoku-pondering") !== "false";
} catch { updateLoadSafe = false; notify("上次连珠记录无法恢复，已开始新局；原无禁手记录不受影响", true); }
function persist() {
  analysisUpdates.cancel();
  if(archiveReady)archiveCurrent();
  try {
    localStorage.setItem(STORAGE, JSON.stringify({ unified: true, record: session.record(), perspective, openingPlan: openingBook.snapshot(session),
      ...(selfPlay || paused ? { runState: selfPlay ? "spectator" : "paused" } : {}),
      analysis: { version: 1, playerColor: analysis.playerColor, positionKey: analysis.positionKey, moves: analysis.moves, points: analysis.history } })); saveFailed = false; return true;
  } catch { if (!saveFailed) notify("此局暂未保存，请从菜单导出完整记录", true); saveFailed = true; return false; }
}
let archiveReady=false;
function archiveCurrent() {const warned=archive.failed;if(!archive.capture(session.record(),{version:APP_VERSION,...thinkingSettings($("#timeSelect").value),openingPlan:openingBook.snapshot(session)})&&!warned)notify("近期对局暂未保存，可先导出棋谱",true);}
function positionChanged(reset = false, automaticResult = null) {
  if (session.workflow !== "follow") perspective = session.playerColor || 1;
  const key = `${session.rule}:${session.options.seed ? session.options.seed.board.join("") + session.options.seed.sideToMove : "opening"}`;
  if (automaticResult && !reset && perspective === analysis.playerColor && key === analysis.positionKey) analysis.advanceAi(session.moves, session.lastMove, automaticResult.assessment);
  else analysis.setPosition(session.moves, perspective, { reset, positionKey: key });
  analysis.finish(session.winner);
  lastAdaptive=automaticResult?.adaptive??null;stats = null; pending = hover = -1; advice = null; persist();
  if (reset) keyboard = 112;
}
positionChanged(true);
if (restoredAnalysis) { analysis.load({ getItem: () => JSON.stringify(restoredAnalysis) }); analysis.finish(session.winner); persist(); }
if (migratedFrom) {
  const existing = archive.list().find(entry => JSON.stringify(entry.record) === JSON.stringify(migratedFrom));
  if (existing) { archive.use(existing.id); archiveCurrent(); }
}
archive.resume(session.record());archiveReady=true;archiveCurrent();
const engine = new GomokuEngine({ rule: session.rule,
  onState: event => { state = event.state; pondering = Boolean(event.pondering); render(); },
  onStats: event => {
    if (hints.accept(event)) hintUpdates.schedule();
    if (modal || event.requestId !== requestId || adaptiveThinking && !deepRoot) return;
    stats = event.stats; statsColor = event.sideToMove;
    if (["play", "w6"].includes(session.stage) && analysis.accept(event)) analysisUpdates.schedule();
    statsUpdates.schedule();
  }
});
function cancel({ keepHints = false } = {}) {
  loupe.hide();
  if (boardContact) boardContact.cancelled = boardContact.gesture = true;
  searchStarted = null;
  cancelSelfPlayTimer(); singleStep=false; hints.cancel({ keepPoints: keepHints }); hintUpdates.cancel();
  statsUpdates.cancel();
  serial++; requestId++; busy = false;adaptiveThinking=false;deepPhase=""; advice = null; forbiddenInput = null; pending = hover = -1; analysis.cancel(); engine.stopPonder();
  // Recording several external opening stones must not restart model loading.
  // Serial guards cancel the old action; rule changes explicitly reset the worker.
  if (engine.ready) engine.cancel();
  state = engine.ready ? "ready" : engine.initPromise ? "loading" : "idle"; pondering = false; stats = null;
}
function configureRule() { if ((engine.rule === "freestyle") !== (session.rule === "freestyle")) { engine.reset(); state = "idle"; } engine.rule = session.rule; }
const manualTurn = () => !paused && !selfPlay && !forbiddenInput && canManualTurn(session, { modal, busy });
const interactive = () => manualTurn() && !session.decision;
const workflowLabel = { copilot: "AI 代下", follow: "手动记录", duel: "AI 对弈", local: "同屏双人" };
function renderAnalysis() {
  statsUpdates.cancel();
  analysisView.render(analysis, session.winner);
  const available = ["play", "w6"].includes(session.stage);
  const ending = endgameEstimate({ winner: session.winner, available, immediate, point: analysis.current, emptyCount });
  const tactical = appearance?.tacticalNotes === false ? null : note;
  const shortTactical = tactical?.tone === "risk" && immediate?.plies === 2 ? `${ending.text} · ${tactical.text}` : tactical?.text;
  const endStatus = $("#endgameEstimate");
  const endingText = ending.source === "board" ? `${ending.text} · 棋盘确认` : ending.source === "engine" ? `${ending.text} · 引擎推演` : ending.text;
  if (endStatus.textContent !== endingText) endStatus.textContent = endingText;
  endStatus.dataset.state = ending.state;
  endStatus.title = ending.source === "engine" ? "按当前搜索路线估计，后续落子会重新推演" : "";
  renderSimpleWinRate($("#simpleWinRate"), analysis, session.winner, { available, ending, tactical: shortTactical,
    waiting: session.stage === "setup" ? "等待开局" : available ? "等待评估" : "开局完成后评估" });
  const name = colorName(perspective), other = colorName(3 - perspective);
  $("#perspectiveName").textContent = `${name}棋`; $("#otherName").textContent = `${other}棋`; $("#trendLegend").textContent = `上方利于${name} · 下方利于${other}`;
  const judgement = $("#positionJudgement");
  const summary = session.winner ? session.description() : !available ? "开局尚未定色，先完成交换与选案"
    : tactical?.text || describePosition(analysis.current, perspective).replaceAll("你的", `${name}棋的`).replaceAll("你", `${name}棋`).replaceAll("AI", `${other}棋`);
  if (judgement.textContent !== summary) judgement.textContent = summary;
  judgement.dataset.tone = tactical?.tone || "";
  $("#positionContext").textContent = session.winner ? "对局已结束" : session.offerCount || session.stage === "choose" ? "第五手提案" : `第 ${session.moves.length} 手`;
  const rateLabel = session.winner ? `对局结果：${session.description()}` : analysis.current?.winRate != null
    ? `估算胜率：${name}棋 ${$("#playerWinRate").textContent}，${other}棋 ${$("#aiWinRate").textContent}` : "当前局势等待评估";
  $("#winRateBar").setAttribute("aria-label", rateLabel);
  const rated = analysis.history.filter(point => point.winRate !== null && point.kind !== "result").length;
  $("#positionTrend").setAttribute("aria-label", `${name}棋估算胜率走势，上方利于${name}，下方利于${other}。共 ${analysis.moves.length} 手，${rated} 个已评估局面。`);
  const info = describeSearch(stats, statsColor, perspective);
  for (const [id, value] of [["searchDepth", info.depth], ["searchScore", info.score], ["searchNodes", info.nodes], ["searchSpeed", info.speed]]) $("#" + id).textContent = value;
  $("#analysisState").toggleAttribute("data-searching", busy || pondering);
  $("#analysisState").textContent = busy ? "AI 分析中" : pondering ? "AI 后台分析中" : "AI 搜索信息";
  $(".analysis-heading span:last-child").textContent = `正值利于${name}棋`;
  const lastEvent = session.events.at(-1);
  const mirrored = session.workflow === "copilot" && lastEvent?.automatic
    && ["stone", "select"].includes(lastEvent.type) && session.lastMove >= 0;
  const compact = session.winner ? summary : shortTactical || (ending.short ? `余 ${ending.short} · ${ending.source === "board" ? "棋盘确认" : "引擎推演"}`
    : mirrored ? `照搬 AI 落点 · ${coordinate(session.lastMove)}`
    : analysis.current?.winRate != null && available ? $("#simpleWinRate").textContent : "胜率待评估");
  inspector?.render(compact, tactical?.tone);
}
function timingText() {
  if (searchStarted === null || !busy || document.hidden) return "";
  const elapsed = Math.floor((performance.now() - searchStarted) / 1000);
  return elapsed >= 1 ? `${elapsed} 秒` : "";
}
function renderTimers() {
  const time = timingText();
  for (const element of document.querySelectorAll("[data-turn-time]")) {
    element.hidden = !time;
    if (element.textContent !== time) element.textContent = time;
  }
}
function syncTurnTimer() {
  renderTimers();
  if (busy && !document.hidden) {
    if (turnTimer === null) turnTimer = setInterval(renderTimers, 500);
  } else if (turnTimer !== null) {
    clearInterval(turnTimer); turnTimer = null;
  }
}
function node(name, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name); for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value); return element;
}
function decorate() {
  if (session.width < 15 && !session.decision && !session.winner) {
    const step = 528 / 14, x = 46 + (7 - (session.width - 1) / 2) * step - 18, length = (session.width - 1) * step + 36;
    svg.append(node("rect", { x, y: x, width: length, height: length, rx: 4, class: "opening-region" }));
  }
  const proposals = [...session.candidates];
  if (session.offerCount) for (const index of advice?.points ?? []) if (!proposals.includes(index)) proposals.push(index);
  for (const [rank, index] of proposals.entries()) {
    const { x, y } = boardPoint(index, appearance?.reversed);
    const group = node("g", { class: `opening-proposal${advice?.points?.includes(index) ? " suggested" : ""}`, "data-proposal": index, "aria-label": `第五手候选 ${rank + 1} ${coordinate(index)}` });
    const text = node("text", { x, y }); text.textContent = `A${rank + 1}`; group.append(node("circle", { cx: x, cy: y, r: 14 }), text); svg.append(group);
  }
  const selected = chosenProposal(session);
  for (const mark of openingMarks(session)) {
    const text = node("text", { ...boardPoint(mark.index, appearance?.reversed),
      class: `opening-order${mark.color === 2 ? " white" : ""}`, "data-order-number": mark.label, "aria-label": `第 ${mark.label} 手 ${colorName(mark.color)}棋 ${coordinate(mark.index)}` });
    text.textContent = mark.label === "5" && selected ? selected.label : mark.label; svg.append(text);
  }
}
function playState() {
  if (session.winner) return "finished";
  if (paused) return "paused";
  if (pending >= 0) return "preview";
  if (state === "error" || forbiddenInput) return "error";
  if (selfPlayTimer !== null) return "interval";
  if (automaticTurn() && state === "loading" && !busy) return "loading";
  if (busy || automaticTurn()) return "thinking";
  return "play";
}
function pointDescription(index) {
  const stone = session.board[index];
  if (stone) return `${coordinate(index)} · ${colorName(stone)}棋${index === session.lastMove ? " · 最近一手" : ""}`;
  const candidate = session.candidates.indexOf(index);
  if (candidate >= 0) return `${coordinate(index)} · 候选 A${candidate + 1}`;
  if (!interactive()) return `${coordinate(index)} · 空点`;
  if (!session.canPoint(index)) return `${coordinate(index)} · 当前不可选`;
  const forbidden = moveVerdict(session.board, index, session.color, session.rule).forbidden;
  return `${coordinate(index)} · ${forbidden ? `黑棋${forbidden}禁手` : "可选空点"}`;
}
function spectatorStatus() {
  if (paused) return "AI 对决已暂停";
  if (state === "error") return "AI 对决已停止 · 请重试或结束接管";
  if (state === "loading" && !busy) return "正在载入 AI 引擎";
  if (selfPlayTimer !== null) return "AI 对决 · 等待下一步";
  if (session.decision || session.offerCount || session.stage === "choose") return "AI 对决 · 正在处理开局";
  return `AI 对决 · ${colorName(session.color)}棋思考中`;
}
const flowContentKeys = new WeakMap();
function renderFlow(previewText, watching) {
  const flow = watching ? { title: spectatorStatus(), note: "双方由同一引擎轮流操作，可随时暂停或结束接管。", actions: [] }
    : openingFlow(session, { busy, state, advice, forbidden: forbiddenInput });
  const quickRematch = session.winner && session.workflow === "duel" && ["freestyle", "renju"].includes(session.rule) && session.playerColor;
  if (quickRematch && !watching) {
    flow.note = "保留当前规则，换个执色再下一局。";
    flow.actions = [{ action: "rematch", value: String(session.playerColor === 1 ? 1 : 0), label: `换执${colorName(3 - session.playerColor)}再来` }];
  } else if (restartRequested && !forbiddenInput) {
    flow.title = "现在开始新局？";
    flow.note = "当前棋局会让位给下一局。";
    flow.actions = [{ action: "restart", value: "cancel", label: "继续本局" }, { action: "restart", value: "confirm", label: "确认开新局" }];
  } else if (paused && !selfPlay) {
    flow.title = "思考已暂停";
    flow.note = "点「继续思考」恢复当前回合。";
  } else if (previewText) {
    flow.title = previewText;
    flow.note = previewReason() || "再点同一点，或点「确认」提交。可点其他交点更换预选。";
  } else if (!flow.actions.length && !automaticTurn() && !busy && !paused && !session.winner && advice?.points?.length && ["play", "w6"].includes(session.stage)) {
    flow.title = "推荐落点";
    flow.note = advice.reasons?.filter(Boolean).join(" · ") || "点坐标预选，确认后落子。";
    flow.actions = advice.points.slice(0, 2).map((index, rank) => ({ action: "preview", value: String(index),
      label: `${coordinate(index)}${advice.reasons?.[rank] ? ` · ${advice.reasons[rank]}` : ""}`, suggested: rank === 0 }));
  } else if (flow.note.includes("触屏再点一次确认") && appearance?.touchConfirm === false) {
    flow.note = "点击交点落子，触屏单点即可确认。";
  }
  for (const [root, hidden] of [[$("#openingFlow"), false], [$("#simpleOpeningFlow"), !display?.simple]]) {
    root.hidden = hidden;
    root.dataset.playState = playState();
    root.toggleAttribute("data-restart", restartRequested);
    const key = JSON.stringify({ flow, stage: session.stage, busy, manual: manualTurn() });
    if (flowContentKeys.get(root) === key) continue;
    flowContentKeys.set(root, key); root.dataset.stage = session.stage;
    root.dataset.actions = String(flow.actions.length); root.title = flow.note;
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    let nextFocus;
    const title = document.createElement("h2"), note = document.createElement("p"), actions = document.createElement("div");
    title.textContent = flow.title; title.setAttribute("role", "status"); note.textContent = flow.note; actions.className = "opening-flow-actions";
    for (const action of flow.actions) {
      const button = document.createElement("button"); button.type = "button"; button.textContent = action.label;
      Object.assign(button.dataset, { flowAction: action.action, value: action.value, suggested: String(action.suggested) });
      if (action.action === "decision") button.dataset.choice = action.value;
      if (action.action === "restart" && action.value === "cancel") button.dataset.restartChoice = "";
      button.disabled = ["decision", "select", "handoff", "preview"].includes(action.action) && !manualTurn(); actions.append(button);
      if (!button.disabled && focused?.dataset.flowAction === action.action && focused.dataset.value === action.value) nextFocus = button;
    }
    root.replaceChildren(title, note, actions);
    if (focused && !hidden) (nextFocus ?? svg).focus({ preventScroll: true });
  }
}
function previewReason() {
  if (pending < 0) return "";
  if (!previewReasons.has(pending)) {
    const forbidden = moveVerdict(session.board, pending, session.color, session.rule).forbidden;
    previewReasons.set(pending, { forbidden, explanation: forbidden ? "" : explainMove(session.board, pending, session.color, session.rule, tactics) });
  }
  const { forbidden, explanation } = previewReasons.get(pending);
  return forbidden ? `黑棋${forbidden}禁手` : appearance?.tacticalNotes === false ? "" : explanation;
}
function previewPoint(index) {
  if (!interactive() || !session.canPoint(index)) return;
  pending = index; hover = -1; render();
}
function renderBoard(requestedMotion = "auto") {
  const keyboardCursor = keyboardActive ? { index: keyboard, available: interactive() && session.canPoint(keyboard) } : null;
  const markers = appearance?.tacticalMap && !session.winner ? tacticalMarkers.filter(marker => marker.index !== pending && !advice?.points?.includes(marker.index)) : [];
  const boardChanged = view.render({ board: session.board, lastMove: session.lastMove, pendingIndex: pending, hoverIndex: hover, canInteract: interactive(), playerColor: session.color, editable: Boolean(session.forbidden), motion: appearance?.stillBoard ? "none" : requestedMotion,
    keyboardCursor, coordinates: appearance?.coordinates, farCoordinates: appearance?.farCoordinates, reversed: appearance?.reversed,
    moveLabels: appearance?.moveNumbers && (!["rif", "taraguchi10"].includes(session.rule) || session.moves.length > 6)
      ? session.moves.slice(-8).map((index, offset, recent) => ({ index, number: session.moves.length - recent.length + offset + 1 })) : [],
    moveHints: showHints ? hints.points.filter(point => !markers.some(marker => marker.index === point.index)) : [],
    tacticalMarkers: markers,
    overlayKey: JSON.stringify([session.width, Boolean(session.decision), session.winner, session.candidates, advice?.points, openingMarks(session), chosenProposal(session)]),
    answerIndex: session.events.at(-1)?.automatic && ["stone","select"].includes(session.events.at(-1)?.type) ? session.lastMove : -1,
    recommendations: session.offerCount || session.stage === "choose" ? [] : (advice?.points ?? []).slice(0, 2).map(index => ({ index })) });
  if (boardChanged) decorate();
  const pointLabel = keyboardCursor ? pointDescription(keyboard) : "";
  const readout = $("#boardCursorStatus");
  if (readout.textContent !== pointLabel) readout.textContent = pointLabel;
}
function render() {
  const stamp = JSON.stringify([Array.from(session.board), session.color, session.rule, session.workflow, session.stage, session.winner]);
  if (stamp !== hintsStamp) {
    hintsStamp = stamp;
    previewReasons.clear();
    const enabled = !session.winner && !isLocalMatch(session) && session.stage !== "setup" && !session.decision && !session.offerCount && session.stage !== "choose";
    const allowedMoves = enabled ? session.allowedMoves({ safe: true }) : [];
    hints.setPosition({ board: session.board, color: session.color, rule: session.rule, stage: session.stage, allowedMoves, enabled });
    emptyCount = session.board.filter(stone => !stone).length;
    tactics = enabled && ["play", "w6"].includes(session.stage) && emptyCount <= 221
      ? tacticalPosition(session.board, session.color, session.rule, allowedMoves) : null;
    defense = -1;
    if (tactics?.threats.length === 1) {
      const threat = tactics.threats[0];
      if (allowedMoves.includes(threat) && explainMove(session.board, threat, session.color, session.rule, tactics) === "挡下一手即胜点") defense = threat;
    }
    tacticalMarkers = tactics ? [
      ...tactics.wins.map(index => ({ index, kind: "win" })),
      ...tactics.threats.filter(index => !tactics.wins.includes(index)).map(index => ({ index, kind: index === defense ? "block" : "threat" }))
    ] : [];
    immediate = tactics?.wins.length ? { plies: 1, winner: session.color }
      : tactics && emptyCount === 1 ? immediateEnding(session.board, session.color, session.rule, allowedMoves)
      : forcedReplyEnding(tactics, session.color, session.rule);
    note = null;
    if (tactics?.wins.length) {
      note = { tone: "attack", text: `可一手取胜 · ${tactics.wins.slice(0, 3).map(coordinate).join("、")}${tactics.wins.length > 3 ? " 等" : ""}` };
    } else if (tactics?.threats.length) {
      const threat = tactics.threats[0];
      note = defense >= 0
        ? { tone: "defend", text: `先防守 · ${coordinate(threat)}` }
        : { tone: "risk", text: tactics.threats.length > 1 ? `对方胜点 · ${tactics.threats.slice(0, 3).map(coordinate).join("、")}${tactics.threats.length > 3 ? " 等" : ""}` : `对方胜点 ${coordinate(threat)} · 当前不能封堵` };
    }
  }
  document.documentElement.classList.toggle("opening-simple", Boolean(display?.simple));
  document.body.classList.toggle("local-match", isLocalMatch(session));
  const requestedBoardMotion = boardMotion; boardMotion = "auto";
  const previewText = pending >= 0 ? `再点一次确认 · ${coordinate(pending)}` : "";
  renderBoard(requestedBoardMotion);
  const status = playState();
  document.body.dataset.matchState = status;
  const watching = selfPlay && !session.winner && session.stage !== "setup";
  const text = paused ? `${pauseReason || "思考已暂停"} · 待下${colorName(session.color)}棋`
    : status === "loading" ? "正在载入 AI 引擎"
    : watching ? spectatorStatus()
    : busy ? deepPhase || (automaticTurn() ? `AI 正在下${colorName(session.color)}棋` : "正在分析当前操作…")
    : previewText || session.description();
  const title = text + (!busy && !paused && (lastAdaptive || advice?.adaptive) && !session.winner ? ` · ${(lastAdaptive ?? advice.adaptive).status}` : "");
  if ($("#stateText").textContent !== title) $("#stateText").textContent = title;
  $("#stateText").title = title; $("#stateIndicator").className = `state-indicator${busy || status === "loading" ? " thinking" : session.winner ? " finished" : ""}`;
  $("#stateIndicator").parentElement.dataset.playState = status;
  const turn = $("#matchTurn");
  if (turn) {
    turn.hidden = session.winner || ["setup", "choose"].includes(session.stage) || session.decision || session.offerCount > 0;
    turn.classList.toggle("light-turn", session.color === 2);
    turn.textContent = `${colorName(session.color)}棋`;
  }
  const rule = $("#searchClock .rule-chip"), flow = $("#searchClock .workflow-chip");
  if (rule.textContent !== RULES[session.rule]) rule.textContent = RULES[session.rule];
  const workflow = `${workflowLabel[session.workflow]} · `;
  if (flow.textContent !== workflow) flow.textContent = workflow;
  const last = session.lastMove >= 0 ? ` · 最近落子 ${coordinate(session.lastMove)}` : "";
  $("#searchClock").title = `${workflowLabel[session.workflow]} · ${RULES[session.rule]} · ${session.playerColor ? `我方当前执${colorName(session.playerColor)}` : "开局角色待选"}${last}`;
  const first = session.events[0], forcedOnly = session.events.length === 1 && !session.options.seed && ["rif", "taraguchi10"].includes(session.rule) && first?.type === "stone" && first.index === 112 && first.automatic;
  $("#undoButton").disabled = pending < 0 && (forcedOnly || !session.events.length || session.workflow === "duel" && !session.actors.includes(0)); $("#retryButton").hidden = state !== "error";
  $("#simpleUndoButton").disabled = $("#undoButton").disabled;
  const automatic = automaticTurn(), canRecommend = !isLocalMatch(session) && !automatic && !paused && !modal && !session.winner
    && session.stage !== "setup" && !forbiddenInput && !(session.workflow === "copilot" && session.decision);
  const recommending = canRecommend && busy;
  const confirming = pending >= 0 && interactive();
  const recommendLabel = confirming ? "确认落子" : recommending ? "取消推荐" : advice ? "收起推荐" : "推荐";
  for (const button of [$("#recommendButton"), $("#simpleRecommendButton")]) {
    button.disabled = !confirming && (!canRecommend || (!advice && !busy && state !== "ready" && !tactics?.wins.length && defense < 0));
    button.toggleAttribute("data-board-confirm", confirming);
    if (confirming) button.removeAttribute("aria-pressed");
    else button.setAttribute("aria-pressed", String(Boolean(advice) || recommending));
    button.setAttribute("aria-label", recommendLabel);
    button.title = confirming ? `确认 ${coordinate(pending)}` : recommending || advice ? recommendLabel : "分析开局动作或落点（最多 1 秒搜索）";
  }
  const undoLabel = confirming ? "取消预选" : "悔棋";
  for (const button of [$("#undoButton"), $("#simpleUndoButton")]) {
    button.querySelector("span").textContent = undoLabel;
    button.setAttribute("aria-label", undoLabel);
    button.title = confirming ? "清除当前触屏落点" : "撤回上次操作，包含换色与候选";
  }
  $("#simpleUndoButton small").textContent = confirming ? "保留原局面" : "撤回上次操作";
  $("#recommendButton span").textContent = recommendLabel;
  $("#recommendationLegend").hidden = !advice; $("#secondRecommendation").hidden = (advice?.points?.length ?? 0) < 2 || session.offerCount || session.stage === "choose";
  $("#recommendationNote").textContent = advice?.choice ? `建议${({ swap: "交换", keep: "保持", ten: "十打" })[advice.choice]}` : advice && session.offerCount ? "候选建议" : advice && session.stage === "choose" ? "绿圈首选" : "";
  $("#recommendationLegend .first").hidden = !advice?.points || Boolean(session.offerCount) || session.stage === "choose";
  const normalAdvice = !session.offerCount && session.stage !== "choose" ? advice?.points ?? [] : [];
  for (const [rank, key] of [...$("#recommendationLegend").querySelectorAll(".recommendation-key")].entries()) {
    const index = normalAdvice[rank];
    const label = rank === 0 ? "首选" : "次选";
    const text = index === undefined ? label : `${label} ${coordinate(index)}`;
    const reason = index === undefined ? "" : advice?.reasons?.[rank];
    const description = reason ? `${text} · ${reason}` : text;
    if (key.lastChild.textContent !== description) key.lastChild.textContent = description;
    if (index === undefined) delete key.dataset.previewPoint;
    else key.dataset.previewPoint = String(index);
    key.disabled = index === undefined || !interactive();
  }
  for (const selector of [".time-control", ".ponder-control"]) $(selector).hidden = session.decision || isLocalMatch(session);
  $(".color-control").hidden = session.decision || session.workflow !== "follow";
  $(".game-settings").dataset.controls = session.workflow === "follow" ? "3" : "2";
  $("#colorSelect").value = perspective; $("#colorSelect").disabled = session.workflow !== "follow"; $("#perspectiveLabel").textContent = session.workflow === "follow" ? "分析视角" : "你的执色";
  $("#timeSelect").disabled = busy && !selfPlay; $("#ponderToggle").disabled = busy;
  svg.setAttribute("aria-label", `15 乘 15 ${RULES[session.rule]}棋盘。${text}。${session.width < 15 ? `限中央 ${session.width} 乘 ${session.width}。` : ""}${last ? `最近落子 ${coordinate(session.lastMove)}。` : ""}方向键选点${interactive() ? "，回车确认" : ""}。`);
  svg.setAttribute("aria-disabled", String(!interactive()));
  Object.assign(svg.dataset, { stage: session.stage, rule: session.rule, workflow: session.workflow });
  display?.render({ playerColor: session.playerColor, winner: session.winner, state, text, busy });
  if (display?.simple) {
    $("#simpleColorLabel").textContent = "对局"; $("#simpleColor small").textContent = `${workflowLabel[session.workflow]} · ${RULES[session.rule]}`;
    $("#simpleColor").setAttribute("aria-label", `对局设置：${RULES[session.rule]}，${workflowLabel[session.workflow]}`);
    $("#simpleRecommendLabel").textContent = busy && automatic ? "AI 落子中" : recommendLabel;
    $("#simpleRecommendNote").textContent = confirming ? [coordinate(pending), previewReason()].filter(Boolean).join(" · ") : recommending ? "正在分析" : busy ? "请稍候"
      : normalAdvice.length ? [coordinate(normalAdvice[0]), advice.reasons?.[0] || normalAdvice.slice(1, 2).map(coordinate)[0]].filter(Boolean).join(" · ")
      : advice ? "关闭建议标记" : "AI 落点建议";
  }
  renderFlow(previewText, watching);
  renderAnalysis();
  enhancements?.render();
  boardFacts?.render();
  motion.render({ text, busy, paused, winner: session.winner, currentColor: session.color, state });
  syncTurnTimer();
}
async function syncPonder() {
  if (isLocalMatch(session) || busy || modal || forbiddenInput || session.winner || !hints.position?.enabled || !$("#ponderToggle").checked || paused || document.hidden || advice || automaticTurn()) { engine.stopPonder(); return; }
  if (engine.pondering) return;
  const id = ++requestId; analysis.begin(id, session.color);
  hints.begin(id);
  try { await engine.ponder({ board: session.board, sideToMove: session.color, requestId: id, allowSetup: true,
    multiPV: showHints ? HINT_COUNT : 1, sliceMs: HINT_SLICE_MS, allowedMoves: hints.position.allowedMoves }); } catch (error) { if (error.name !== "AbortError") render(); }
}
async function prepare() {
  const token = serial; if (paused || modal || forbiddenInput || session.winner || session.stage === "setup") return;
  if (isLocalMatch(session)) return;
  if (selfPlay && document.hidden) return;
  try {
    if (automaticTurn() && openingBook.plan(session)) { await autoPlay(); return; }
    await engine.init(); if (token !== serial || modal) return;
    if (automaticTurn()) await autoPlay();
    else if (session.workflow === "copilot" && session.decision && session.actor === 0 && !advice) await recommend({automatic:true});
    else await syncPonder();
  } catch (error) { if (error.name !== "AbortError") { render(); notify(error.message, true); } }
}
function searchFor(token) { return async (options,context={}) => {
  if (token !== serial || modal) throw new DOMException("操作已取消", "AbortError");
  const id = ++requestId;deepRoot=Boolean(context.root) || options.board===session.board;
  const root = hints.position?.enabled && options.sideToMove === session.color && Array.from(options.board).every((value,index) => value === session.board[index]);
  if (root) hints.begin(id); else hints.job=null;
  // Hypothetical fifths and swap evaluations never enter the actual trend.
  if (["play", "w6"].includes(session.stage) && deepRoot && root) analysis.begin(id, options.sideToMove);
  if(adaptiveThinking && !deepRoot)analysis.cancel();
  const multiPV = root && showHints && automaticTurn() && !options.balance && (!adaptiveThinking || options.multiPV > 1) ? Math.max(HINT_COUNT, options.multiPV ?? 1) : options.multiPV;
  const result = await engine.search({ ...options, ...(multiPV ? { multiPV } : {}), requestId: id });
  if (token !== serial || modal) throw new DOMException("操作已取消", "AbortError"); return result;
}; }
function commit(event, automatic = false, result = null) {
  if (!automatic) restartRequested = false;
  boardMotion = ["stone","select"].includes(event.type) ? "move" : "auto";
  const continuation = automatic && event.type === "stone" && ["play", "w6"].includes(session.stage) ? result : null;
  if(continuation?.adaptive)analysis.begin(requestId,session.color);
  if (continuation) analysis.accept({ requestId, sideToMove: session.color, stats: continuation });
  session.apply(event, { automatic }); if (session.winner) selfPlay=false; if (automatic && event.type === "stone") openingBook.remember(session);
  positionChanged(false, continuation); render(); if (["stone","select"].includes(event.type)) sound.playStone();
}
function placeForcedCenter() {
  const event=forcedOpeningMove(session);
  if (!event) return false;
  commit(event, true); return true;
}
async function autoPlay() {
  if (busy || modal || session.winner) return;
  const token = serial; busy = true;deepPhase=""; engine.stopPonder(); render();
  const settings={isCancelled:()=>token!==serial || modal || paused,cancelSearch:()=>engine.cancel(),onProgress:phase=>{deepPhase=phase;render();}};
  let delayNext=false;
  try { while (token === serial && !modal && automaticTurn()) {
    searchStarted = performance.now();
    const actorColor=session.actor===session.blackSeat?1:2;
    const chosen=selfPlay ? spectator[actorColor===1?"black":"white"] : "shared";
    const budget=chosen==="shared"?$("#timeSelect").value:chosen;
    adaptiveThinking=budget===ADAPTIVE_MODE;
    const time = Number(budget), openingBatch = session.rule === "rif" && ["b1", "w2", "b3"].includes(session.stage);
    const planned = openingBatch ? openingBook.plan(session) : null;
    const suggestion = planned ? { points: [planned.points[session.moves.length]] }
      : adaptiveThinking ? await adviseAdaptiveOpening(session,searchFor(token),settings)
      : await adviseOpening(session, searchFor(token), openingBatch ? Math.max(100, Math.floor(time / 2)) : time, { includeAlternative: false });
    if (token !== serial || modal) return;
    if(suggestion.adaptive && !engine.ready)state="idle";
    if (session.decision) commit({ type: "decision", choice: suggestion.choice }, true);
    else if (session.offerCount) for (const index of suggestion.points) commit({ type: "offer", index }, true);
    else commit({ type: session.stage === "choose" ? "select" : "stone", index: suggestion.points[0] }, true, suggestion.result);
    if(singleStep && selfPlay && !session.winner) { singleStep=false; paused=true; pauseReason="已完成一步"; break; }
    if(selfPlay && !session.winner && Number(spectator.delay)>0) { delayNext=true; break; }
  } } catch (error) { if (error.name !== "AbortError" && token === serial) { state = "error"; notify(`AI 未完成操作：${error.message}。可重试或悔棋。`, true); } }
  finally { if (token === serial) { const reinit=!engine.ready && Boolean(deepPhase);busy = false;searchStarted = null;adaptiveThinking=false;deepPhase=""; if(state !== "error" && delayNext && !paused && selfPlay) selfPlayTimer=setTimeout(()=>{selfPlayTimer=null;void prepare();},Number(spectator.delay)); render(); if(state !== "error" && selfPlayTimer===null) {if(reinit && !paused)void prepare();else void syncPonder();} } }
}
async function recommend({automatic=false}={}) {
  if (isLocalMatch(session)) return;
  if (busy || advice) { cancel({ keepHints: true }); render(); void prepare(); return; }
  if (!manualTurn()) return;
  if (!automatic && (tactics?.wins.length || defense >= 0)) {
    const points = tactics.wins.length ? tactics.wins.slice(0, 2) : [defense]; engine.stopPonder();
    advice = { points, reasons: points.map(index => explainMove(session.board, index, session.color, session.rule, tactics)) };
    pending = hover = -1; render(); return;
  }
  if (state !== "ready") return;
  const token = serial; busy = true;searchStarted = performance.now();adaptiveThinking=automatic && $("#timeSelect").value===ADAPTIVE_MODE;engine.stopPonder(); pending = hover = -1; render();
  try { const suggestion = adaptiveThinking?await adviseAdaptiveOpening(session,searchFor(token),{isCancelled:()=>token!==serial || modal || paused,cancelSearch:()=>engine.cancel(),onProgress:phase=>{deepPhase=phase;render();}}):await adviseOpening(session, searchFor(token), 1000);
    if (token !== serial) return;
    if(suggestion.adaptive && !engine.ready)state="idle";
    advice = { ...suggestion, reasons: suggestion.points?.slice(0, 2).map(index => explainMove(session.board, index, session.color, session.rule, tactics)) };
    if (suggestion.result && ["play", "w6"].includes(session.stage)) analysis.accept({ requestId, sideToMove: session.color, stats: suggestion.result });
    persist(); notify(suggestion.note);
  } catch (error) { if (error.name !== "AbortError" && token === serial) notify(error.message, true); }
  finally { if (token === serial) { busy = false;searchStarted = null;adaptiveThinking=false;deepPhase=""; render();if(advice && !engine.ready)void prepare(); else void syncPonder(); } }
}
function handoff() {
  if (!manualTurn() || session.workflow !== "copilot" || session.stage !== "play" || session.copilotReady) return;
  cancel(); commit({ type: "handoff" }); void prepare();
}
function onModal(open) { if (open) { restartRequested = false; inspector?.dismiss(false); cancel(); } modal = open; if(!open)configureRule();render(); if (!open) void prepare(); }
async function place(index) {
  if (!interactive()) return;
  if (!session.canPoint(index)) {
    const occupied = Number.isInteger(index) && index >= 0 && Boolean(session.board[index]);
    notify(index < 0 ? "请选择棋盘上的交叉点" : occupied ? "这里已有棋子，请选择空点" : session.stage === "choose" ? "请点已提出的候选" : session.offerCount ? "候选需合法且不能对称等价；可悔棋修改" : `这一手只能落在中央 ${session.width} × ${session.width} 空点`); return;
  }
  const verdict = moveVerdict(session.board, index, session.color, session.rule);
  if (!session.offerCount && session.stage !== "choose" && verdict.forbidden) {
    if (session.workflow === "duel" || isLocalMatch(session)) {
      pending = -1; render(); notify(`${coordinate(index)} 是黑棋${verdict.forbidden}禁手，请换一个落点`, true); return;
    }
    cancel(); forbiddenInput = { index, reason: verdict.forbidden }; render();
    (display?.simple ? $("#simpleOpeningFlow") : $("#openingFlow")).querySelector('[data-value="cancel"]')?.focus({ preventScroll: true });
    return;
  }
  cancel(); commit({ type: session.offerCount ? "offer" : session.stage === "choose" ? "select" : "stone", index }); void prepare();
}
function decision(choice) { if (!manualTurn() || !session.decision) return; cancel(); commit({ type: "decision", choice }); void prepare(); }
function newGame(options = { ...session.options, seed: null, initialBlackSeat: null }) { const next=new OpeningSession(options);archiveCurrent();archive.begin();restartRequested=false;paused=false;selfPlay=false;cancel(); boardMotion="reset"; session = next; configureRule(); perspective = session.playerColor || 1; positionChanged(true); placeForcedCenter(); render(); if(!modal)void prepare(); }
function requestNewGame() {
  const established = session.moves.length >= 10 || session.options.seed?.board.some(Boolean) && session.moves.length > 0;
  if (session.winner || !established) { newGame(); return; }
  restartRequested = !restartRequested;
  render();
  if (restartRequested) $(display?.simple ? "#simpleOpeningFlow [data-restart-choice]" : "#openingFlow [data-restart-choice]")?.focus({ preventScroll: true });
}
function restoreArchived(entry) {
  const next=sessionFromRecord(entry.record);archiveCurrent();archive.use(entry.id);restartRequested=false;paused=false;selfPlay=false;cancel();boardMotion="reset";session=next;openingBook.restore(session,entry.meta?.openingPlan);configureRule();perspective=session.playerColor||1;positionChanged(true);placeForcedCenter();render();if(!modal)void prepare();return true;
}
const dialogs = createOpeningDialogs({ getSession: () => session, onNew: newGame, onModal });
$("#recommendationLegend").addEventListener("click", event => {
  const button = event.target.closest("[data-preview-point]");
  const index = Number(button?.dataset.previewPoint);
  if (button && inputPolicy.accepts(event)) previewPoint(index);
});
svg.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown ArrowLeft ArrowRight Home End PageUp PageDown [ ] Enter Space 1 2 N B R Z P");
const indexAt = event => { const index = view.indexForTarget(event.target); return index >= 0 ? index : view.nearestIntersection(event.clientX, event.clientY); };
svg.addEventListener("pointerdown", event => {
  if (!inputPolicy.accepts(event)) return;
  pointerType = event.pointerType;
  if (pointerType === "mouse") boardContact = null;
  else if (event.isPrimary === false) {
    if (boardContact) { boardContact.gesture = true; boardContact.cancelled = true; }
    loupe.hide();
  } else {
    const aiming = appearance?.touchLoupe && appearance.touchConfirm && interactive();
    boardContact = { id: event.pointerId, x: event.clientX, y: event.clientY, gesture: false, aiming, cancelled: false, aimIndex: -1 };
    if (aiming) {
      const index = indexAt(event);
      boardContact.aimIndex = index;
      loupe.draw(index, { board: session.board, color: session.color, available: session.canPoint(index), reversed: appearance.reversed });
    }
  }
  if (keyboardActive) { keyboardActive = false; renderBoard(); boardFacts?.render(); }
});
svg.addEventListener("pointermove", event => {
  if (!inputPolicy.accepts(event)) return;
  if (event.pointerType !== "mouse") {
    if (boardContact?.id !== event.pointerId || boardContact.cancelled) return;
    if (Math.hypot(event.clientX - boardContact.x, event.clientY - boardContact.y) > 12) boardContact.gesture = true;
    if (boardContact.aiming && interactive()) {
      const index = view.nearestIntersection(event.clientX, event.clientY);
      boardContact.aimIndex = index;
      loupe.draw(index, { board: session.board, color: session.color, available: session.canPoint(index), reversed: appearance.reversed });
    }
    return;
  }
  if (!interactive()) return;
  const index = indexAt(event), next = session.canPoint(index) ? index : -1;
  if (hover !== next) { hover = next; renderBoard(); }
});
svg.addEventListener("pointerup", event => {
  if (!inputPolicy.accepts(event)) return;
  if (boardContact?.id !== event.pointerId) return;
  loupe.hide();
  if (boardContact.aiming && boardContact.gesture && !boardContact.cancelled) previewPoint(boardContact.aimIndex);
});
svg.addEventListener("pointercancel", event => {
  if (!inputPolicy.accepts(event)) return;
  if (boardContact?.id !== event.pointerId) return;
  boardContact.gesture = boardContact.cancelled = true; loupe.hide();
});
svg.addEventListener("pointerleave", () => { if (hover !== -1) { hover = -1; renderBoard(); } });
svg.addEventListener("focusout", event => {
  if (keyboardActive && !svg.contains(event.relatedTarget)) { keyboardActive = false; renderBoard(); boardFacts?.render(); }
});
svg.addEventListener("click", event => {
  if (!inputPolicy.accepts(event)) { notify(inputNotice, true); return; }
  if (event.detail !== 0 && (event.pointerType || pointerType) !== "mouse" && boardContact?.gesture) return;
  if (!interactive()) return; const index = indexAt(event);
  if (!session.canPoint(index)) {
    void place(index); return;
  }
  if ((event.pointerType || pointerType) !== "mouse" && event.detail !== 0 && appearance?.touchConfirm !== false && pending !== index) previewPoint(index);
  else void place(index);
});
function recommendFromKeyboard(event) {
  if (event.key.toLowerCase() !== "r" || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const button = $(display?.simple ? "#simpleRecommendButton" : "#recommendButton");
  if (button.disabled) return;
  event.preventDefault();
  if (pending >= 0) void recommend();
  else button.click();
}
svg.addEventListener("keydown", event => {
  if (!inputPolicy.accepts(event)) return;
  recommendFromKeyboard(event);
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (selfPlay && paused && event.key === "ArrowRight") return;
  const key = event.key.toLowerCase();
  if (interactive() && ["1", "2", "n", "b"].includes(key)) {
    const points = session.stage === "choose" ? session.candidates : advice?.points;
    if (!points?.length) return;
    const current = keyboardActive ? points.indexOf(keyboard) : -1;
    const rank = key === "1" ? 0 : key === "2" ? 1 : key === "n" ? (current + 1) % points.length
      : current < 0 ? points.length - 1 : (current + points.length - 1) % points.length;
    const index = points[rank];
    if (index !== undefined) {
      event.preventDefault(); keyboard = index; keyboardActive = true; pending = hover = -1; render();
    }
    return;
  }
  const reversed = appearance?.reversed;
  const visual = boardKeyboardIndex(reversed ? 224 - keyboard : keyboard, event.key);
  const next = event.key === "End" && session.lastMove >= 0 ? session.lastMove : reversed && visual !== null ? 224 - visual : visual;
  if (next !== null) {
    event.preventDefault();
    keyboard = next;
    keyboardActive = true; pending = hover = -1; render();
  } else if (interactive() && ["Enter", " "].includes(event.key)) { event.preventDefault(); if (!event.repeat) void place(pending >= 0 ? pending : keyboard); }
});
svg.addEventListener("keydown", event => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const key = event.key.toLowerCase();
  if (key === "z" && !$("#undoButton").disabled) { event.preventDefault(); $("#undoButton").click(); }
  if (key === "p" && (paused || canPauseThinking())) { event.preventDefault(); if (paused) resumeThinking(); else pauseThinking(); }
});
for (const root of [$("#openingFlow"), $("#simpleOpeningFlow")]) root.addEventListener("click", event => {
  const button = event.target.closest("[data-flow-action]"); if (!button || button.disabled) return;
  if (!inputPolicy.accepts(event)) { notify(inputNotice, true); return; }
  const { flowAction: action, value } = button.dataset;
  if (action === "start" && session.stage === "setup") { cancel(); commit({ type: "start", initialBlackSeat: Number(value) }); placeForcedCenter(); void prepare(); }
  else if (action === "decision") decision(value);
  else if (action === "select") void place(Number(value));
  else if (action === "preview") previewPoint(Number(value));
  else if (action === "rematch" && session.winner) newGame({ ...session.options, seed: null, initialBlackSeat: Number(value) });
  else if (action === "handoff") handoff();
  else if (action === "restart") {
    if (value === "confirm") newGame();
    else { restartRequested = false; render(); $(display?.simple ? "#simpleRestart" : "#restartButton").focus({ preventScroll: true }); }
  }
  else if (action === "retry") { cancel(); render(); void prepare(); }
  else if (action === "forbidden" && forbiddenInput) {
    const { index } = forbiddenInput; cancel();
    if (value === "confirm") commit({ type: "stone", index });
    else { keyboard = index; render(); svg.focus({ preventScroll: true }); }
    void prepare();
  }
});
for (const button of [$("#recommendButton"), $("#simpleRecommendButton")]) {
  button.onclick = event => {
    if (pending >= 0 && !inputPolicy.accepts(event)) { notify(inputNotice, true); return; }
    return pending >= 0 ? void place(pending) : void recommend();
  };
}
$("#undoButton").onclick = () => { if (pending >= 0 && !busy) { pending = -1; render(); return; } if (!session.events.length) return; paused=false;selfPlay=false;cancel(); boardMotion="undo"; const plan = openingBook.snapshot(session); session = session.undo();
  // A system-placed mandatory center is not a separate decision to undo.
  if (forcedOpeningMove(session) && session.events.at(-1)?.type === "start") session = session.undo();
  else if (forcedOpeningMove(session)) session.apply({type:"stone",index:112},{automatic:true});
  openingBook.restore(session, plan); positionChanged(); render(); void prepare(); };
$("#simpleUndoButton").onclick = () => $("#undoButton").click();
$("#restartButton").onclick = requestNewGame;
$("#retryButton").onclick = () => { cancel(); render(); svg.focus({ preventScroll: true }); void prepare(); };
$("#colorSelect").onchange = () => {
  if (session.workflow !== "follow") return;
  const color = Number($("#colorSelect").value);
  if (![1, 2].includes(color) || perspective === color) return;
  perspective = color; analysis.changePerspective(color); renderAnalysis(); persist();
};
$("#timeSelect").onchange = () => { try { localStorage.setItem("gomoku-thinking-ms", $("#timeSelect").value); } catch {} };
$("#ponderToggle").onchange = () => { try { localStorage.setItem("gomoku-pondering", String($("#ponderToggle").checked)); } catch {} void syncPonder(); };
setupCustomUi({ getPosition: () => ({ board: session.board, currentColor: session.color, playerColor: session.playerColor, workflow: session.workflow, lastMove: session.lastMove }), notify, onModalChange: onModal,
  applyRecord: record => { newGame({ rule: session.rule, workflow: session.workflow, initialBlackSeat: record.playerColor === 1 ? 0 : 1, seed: record.setup }); return persist(); }
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
  if (forbiddenInput) {
    event.preventDefault(); keyboard = forbiddenInput.index; forbiddenInput = null; render(); svg.focus({ preventScroll: true }); void prepare();
  } else if (pending >= 0) {
    event.preventDefault(); pending = -1; render();
  }
});
display = setupDisplayModes({ onNewGame: requestNewGame, onChange: () => { hover = -1; inspector?.layout(); render(); }, onOpenSettings: dialogs.openModes });
$("#simpleColor").addEventListener("keydown", recommendFromKeyboard);
setupRecordUi({ getRecord: () => session.record(), notify, onModalChange: onModal,
  applyRecord: record => { restoreArchived({ record }); return persist(); }
});
function saveForBackground() {
  backgroundPosition ??= { game: session, events: session.events.length, watching: selfPlay && !paused };
  hover = -1;
  if (boardContact) boardContact.gesture = boardContact.cancelled = true;
  loupe.hide();
  if (selfPlay && !paused && !session.winner) {
    cancel({ keepHints: true }); paused = true; pauseReason = "切到后台已暂停";
  }
  render(); persist();
}
function returnToGame() {
  const checkpoint = backgroundPosition; backgroundPosition = null;
  if (!checkpoint || checkpoint.game !== session || modal) return;
  if (checkpoint.watching && paused) notify(`AI 自战已暂停，待下${colorName(session.color)}棋。可继续或单步。`);
  else if (checkpoint.events !== session.events.length) {
    notify(session.winner ? session.description() : session.lastMove >= 0 ? `对局已更新 · 最近落子 ${coordinate(session.lastMove)}` : session.description());
  }
  render();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) saveForBackground(); else returnToGame();
  void syncPonder();
});
window.addEventListener("pagehide", saveForBackground);
window.addEventListener("pageshow", event => { if (event.persisted && !document.hidden) { returnToGame(); void syncPonder(); } });
function pauseThinking() { if(!canPauseThinking())return;cancel({ keepHints: true });paused=true;pauseReason="思考已暂停";persist();render(); }
function resumeThinking() { paused=false;pauseReason="";persist();render();void prepare(); }
function stepThinking() { if(!selfPlay || !paused || session.winner || modal)return;singleStep=true;paused=false;render();void prepare(); }
document.addEventListener("keydown", event => {
  if(event.defaultPrevented || !selfPlay || modal || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target?.closest?.("input,select,textarea,button,a,summary,[contenteditable], [data-release-notes], [role=tablist]"))return;
  if(event.key===" "){event.preventDefault();if(paused)resumeThinking();else pauseThinking();}
  else if(event.key==="ArrowRight" && paused){event.preventDefault();stepThinking();}
});
enhancements = setupGameEnhancements({
  sound,
  spectatorSettings: spectator,
  onSpectatorChange: (key,value) => {
    if(!spectatorOptions[key]?.includes(value))return;
    spectator[key]=value;
    try { localStorage.setItem("gomoku-spectator-settings",JSON.stringify(spectator)); } catch {}
  },
  stepSelfPlay: stepThinking,
  getControlState: () => isLocalMatch(session) ? null : ({ showHints, selfPlay, canSelfPlay: session.workflow === "duel" && session.stage !== "setup" && !session.winner }),
  toggleHints: () => { showHints=!showHints; try { localStorage.setItem("gomoku-show-hints", String(showHints)); } catch {} engine.stopPonder(); render(); void syncPonder(); },
  toggleSelfPlay: () => {
    if (session.workflow !== "duel" || session.stage === "setup" || session.winner) return;
    selfPlay=!selfPlay; paused=false; pauseReason=""; cancel(); persist(); render(); void prepare();
  },
  getPosition: () => ({ board: session.board, currentColor: session.color, playerColor: session.playerColor, workflow: session.workflow, winner: session.winner, lastMove:session.lastMove,candidates:session.candidates, state,canPause:canPauseThinking(),paused,selfPlay,ruleLabel: RULES[session.rule], reversed: appearance?.reversed }),
  getRecord: () => session.record(),
  archive,resumeRecord:restoreArchived,
  pauseSearch:pauseThinking,
  resumeSearch:resumeThinking,
  applyRecord: record => { newGame({ rule: session.rule, workflow: session.workflow, initialBlackSeat: record.playerColor === 1 ? 0 : 1, seed: record.setup }); return persist(); },
  onWorkspace: onModal, newGame: () => newGame(), exitSimple: () => display.leave(), notify,
  cancelSearch: () => engine.cancel(),
  search: async options => {
    const token = serial,rule=options.rule??session.rule;
    if((engine.rule==="freestyle")!==(rule==="freestyle")){engine.reset();state="idle";}engine.rule=rule;
    await engine.init();
    if (!modal || token !== serial) throw new DOMException("复盘已取消", "AbortError");
    return engine.search({ ...options, requestId: ++requestId });
  }
});
function syncInputCompatibility() {
  for (const button of document.querySelectorAll('[data-input-compat]')) button.setAttribute('aria-checked', String(inputPolicy.compatible));
}
document.addEventListener('click', event => {
  if (!event.target.closest?.('[data-input-compat]')) return;
  const enabled = inputPolicy.setCompatible(!inputPolicy.compatible);
  syncInputCompatibility();
  notify(enabled ? '辅助输入兼容已开启，允许模拟输入。' : '辅助输入兼容已关闭。');
});
syncInputCompatibility();
inspector = setupMatchInspector();
const updateGate = createSafeUpdateGate({
  state: () => ({ untouched:updateLaunchUntouched, loadSafe:updateLoadSafe, hidden:document.hidden, modal, busy, pending:pending>=0, forbidden:Boolean(forbiddenInput) }),
  storage: { getItem:key=>sessionStorage.getItem(key), setItem:(key,value)=>sessionStorage.setItem(key,value) },
  key: `gomoku-auto-update:${location.pathname}`, save: persist
});
boardFacts = setupBoardFacts({ getSession: () => session, getCursor: () => pending >= 0 ? pending : keyboardActive ? keyboard : -1,
  workflowLabel, getHints: () => hints.position, navigator: window.navigator, notify });
setupBoardAppearance({ document, board: svg, storage: localStorage, onChange: settings => {
  appearance = settings;
  loupe.hide();
  if (boardContact?.aiming) boardContact.cancelled = boardContact.gesture = true;
  document.body.classList.toggle("simple-rate-off", !settings.simpleRate);
  if (!settings.touchConfirm) pending = -1;
  render();
} });
setupReleaseNotes();
setupAppUpdates({ autoApply: version => {
  const decision = updateGate(version); if (decision === true) updateLaunchUntouched = false; return decision;
} });
const transferred=takeArchiveRestore(localStorage);if(transferred)restoreArchived(transferred);

const links = setupPositionLinks({ getRecord: () => session.record(), onModal, notify,
  onLoad(record) {
    restoreArchived({ record });
    if (automaticTurn() || session.workflow === "copilot" && session.decision && session.actor === 0) {
      paused = true;
      pauseReason = "共享棋局已载入";
      persist(); render();
    }
  }
});
const share = $("button[data-share-position]");
const shareSimple = $("button[data-quick-share]");
if (share) share.onclick = () => links.share($("#recordMenu > summary"));
if (shareSimple) shareSimple.onclick = () => links.share($("[data-quick-trigger]"));
links.showSharedPosition();
placeForcedCenter(); render(); void prepare(); if (location.hash === "guide") dialogs.openGuide();
