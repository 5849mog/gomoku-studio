import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { rememberSvgViewKeys, syncSvgChildren } from "../svg-view.js";
import { createBoardView } from "../board-view.js";

test("SVG render keys stay private and keyed nodes keep their identity across updates", () => {
  const dom = new JSDOM('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const svg = dom.window.document.querySelector("svg");
  svg.innerHTML = '<g data-view-key="a"><circle data-view-key="inner" r="1"/></g><g data-view-key="b"/>';
  rememberSvgViewKeys(svg);
  const a = svg.children[0], inner = a.firstElementChild, b = svg.children[1];
  assert.equal(svg.querySelectorAll('[data-view-key]').length, 0);
  const next = svg.cloneNode(false);
  next.innerHTML = '<g data-view-key="b"/><g data-view-key="a"><circle data-view-key="inner" r="2"/><path data-view-key="added"/></g>';
  syncSvgChildren(svg, next.children);
  assert.equal(svg.children[0], b);
  assert.equal(svg.children[1], a);
  assert.equal(a.firstElementChild, inner);
  assert.equal(inner.getAttribute("r"), "2");
  assert.equal(svg.querySelectorAll('[data-view-key]').length, 0);
  dom.window.close();
});

test("live board removes internal keys while preserving hit targets and stones through updates", () => {
  const dom = new JSDOM('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const svg = dom.window.document.querySelector("svg"), board = new Uint8Array(225);
  const view = createBoardView(svg);
  view.render({ board, lastMove: -1, pendingIndex: -1, canInteract: true });
  const target = svg.querySelector('.hit-target:is([aria-label^="选择 I8 "],[aria-label="编辑 I8"])');
  assert.equal(svg.querySelectorAll('.hit-target').length, 225);
  assert.equal(svg.querySelectorAll('[data-view-key], [data-index]').length, 0);
  assert.equal(view.indexForTarget(target), 113);
  assert.equal(view.indexForTarget(dom.window.document.createElement('span')), -1);
  board[112] = 1;
  view.render({ board, lastMove: 112, pendingIndex: -1, canInteract: true });
  assert.ok(svg.querySelector('[data-stone="112"]'));
  assert.equal(svg.querySelector('.hit-target:is([aria-label^="选择 I8 "],[aria-label="编辑 I8"])'), target);
  assert.equal(svg.querySelectorAll('.hit-target').length, 224);
  assert.equal(svg.querySelectorAll('[data-view-key]').length, 0);
  view.render({ board, lastMove: 112, pendingIndex: -1, canInteract: true,
    moveHints: [{ index: 110, color: 2 }, { index: 111, color: 2 }] });
  assert.equal(svg.querySelectorAll('.turn-hint').length, 2);
  assert.equal(svg.querySelectorAll('.turn-hint[data-hint], .turn-hint[data-rank], .turn-hint[data-color]').length, 0);
  assert.match(svg.querySelector('.turn-hint').getAttribute('aria-label'), /白棋下一手候选 1/);
  assert.equal(view.indexForTarget(svg.querySelector('.turn-hint')), -1);
  view.render({ board, lastMove: 112, pendingIndex: -1, canInteract: true, reversed: true });
  assert.equal(view.indexForTarget(svg.querySelector('.hit-target:is([aria-label^="选择 H7 "],[aria-label="编辑 H7"])')), 127);
  dom.window.close();
});
