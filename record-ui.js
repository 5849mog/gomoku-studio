import { createBoardView } from "./board-view.js";
import { MAX_RECORD_BYTES, createRecord } from "./game-record.js";
import { sessionFromRecord, parseSessionRecord, sessionSgf } from "./session-records.js";
import { exportName, downloadText } from "./export-utils.js";
import { RULES } from "./opening-session.js";
import { acceptsTrustedInput } from "./input-policy.js";

export function setupRecordUi({ getRecord, applyRecord, notify, onModalChange }) {
  const $ = selector => document.querySelector(selector), menu = $("#recordMenu"), fileInput = $("#recordFile");
  const dialog = $("#recordDialog"), color = $("#importColor"), preview = createBoardView($("#recordPreview"), { idPrefix: "preview-" });
  let pending, readSerial = 0, imported = false;
  const summary = menu.querySelector("summary");
  function closeMenu(trigger = summary) {
    trigger?.focus({ preventScroll: true });
    menu.open = false;
  }
  function download(format) {
    const record = sessionFromRecord(getRecord()).record();
    const text = format === "sgf" ? sessionSgf(record) : JSON.stringify(record, null, 2) + "\n";
    downloadText(text, exportName('record', format === 'sgf' ? 'sgf' : 'gomoku.json'), format === 'sgf' ? 'application/x-go-sgf' : 'application/json');
    closeMenu(); notify(format === "sgf" && record.rule !== "freestyle" ? "SGF 已导出；完整开局操作请使用五目棋谱" : "棋谱已导出");
  }
  $("#exportJson").addEventListener("click", event => { if (acceptsTrustedInput(event)) download("json"); });
  $("#exportSgf").addEventListener("click", event => { if (acceptsTrustedInput(event)) download("sgf"); });
  function openImport(event) {
    if (!acceptsTrustedInput(event)) return;
    closeMenu(document.body.classList.contains("simple-mode") ? $("[aria-controls='simpleQuickTools']") : summary);
    fileInput.value = ""; fileInput.click();
  }
  $("#importRecord").addEventListener("click", openImport);
  document.addEventListener("pointerdown", event => { if (!menu.contains(event.target)) menu.open = false; });
  menu.addEventListener("focusout", event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) menu.open = false;
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !menu.open || document.querySelector("dialog[open]")) return;
    event.preventDefault(); event.stopImmediatePropagation(); closeMenu();
  }, true);
  fileInput.addEventListener("change", async event => {
    if (!acceptsTrustedInput(event)) return;
    const file = fileInput.files[0], serial = ++readSerial; if (!file) return;
    try {
      if (file.size > MAX_RECORD_BYTES) throw Error("棋谱文件过大，最多支持 1 MiB");
      const parsed = parseSessionRecord(await file.text(), sessionFromRecord(getRecord()).playerColor || 1);
      if (serial !== readSerial) return; pending = parsed; imported = false;
      const game = parsed.session;
      color.parentElement.hidden = !parsed.legacy; color.value = String(game.playerColor || 1);
      preview.render({ board: game.board, lastMove: game.lastMove, pendingIndex: -1, hoverIndex: -1, canInteract: false });
      const stones = game.board.reduce((count, color) => count + Number(Boolean(color)), 0);
      $("#importSummary").textContent = `${RULES[game.rule]} · ${game.moves.length} 手${stones !== game.moves.length ? ` · 盘面 ${stones} 子` : ""} · ${game.description()}`;
      $("#importNotices").textContent = parsed.notices.join(" ");
      onModalChange(true); dialog.showModal();
    } catch (error) { if (serial === readSerial) notify(error.message, true); }
  });
  $("#cancelImport").onclick = () => dialog.close();
  $("#confirmImport").addEventListener("click", event => {
    if (!acceptsTrustedInput(event) || !pending) return;
    try {
      const record = pending.legacy ? sessionFromRecord(createRecord(pending.legacy.moves, Number(color.value), pending.legacy.setup)).record() : pending.session.record();
      const saved = applyRecord(record); imported = true; dialog.close();
      notify(saved ? "棋谱已导入" : "棋谱已导入，但此局暂未保存；关闭前请导出棋谱", !saved);
    } catch (error) { notify(error.message, true); }
  });
  dialog.addEventListener("close", () => {
    pending = null; onModalChange(false);
    const trigger = imported ? $("#boardSvg") : document.body.classList.contains("simple-mode") ? $("[aria-controls='simpleQuickTools']") : summary;
    trigger?.focus({ preventScroll: true });
  });
  return { openImport };
}
