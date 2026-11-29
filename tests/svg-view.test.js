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
  const target = svg.querySelector('[data-index="113"]');
  assert.equal(svg.querySelectorAll('[data-index]').length, 225);
  assert.equal(svg.querySelectorAll('[data-view-key]').length, 0);
  board[112] = 1;
  view.render({ board, lastMove: 112, pendingIndex: -1, canInteract: true });
  assert.ok(svg.querySelector('[data-stone="112"]'));
  assert.equal(svg.querySelector('[data-index="113"]'), target);
  assert.equal(svg.querySelectorAll('[data-index]').length, 224);
  assert.equal(svg.querySelectorAll('[data-view-key]').length, 0);
  dom.window.close();
});
