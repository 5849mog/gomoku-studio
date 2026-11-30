import { SIZE, winningLines } from "./game-rules.js";
import { fitBoardToSlot } from "./board-layout.js";
import { rememberSvgViewKeys, syncSvgChildren, svgViewKey } from "./svg-view.js";

const PAD = 46;
const STEP = 528 / (SIZE - 1);
const COLS = "ABCDEFGHIJKLMNO";
const BOARD_DIRECTIONS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], PageUp: [0, -5], PageDown: [0, 5] };

export function boardKeyboardIndex(index, key) {
  if (key === "Home") return Math.floor(SIZE * SIZE / 2);
  if (key === "[") return Math.floor(index / SIZE) * SIZE;
  if (key === "]") return Math.floor(index / SIZE) * SIZE + SIZE - 1;
  if (!Object.hasOwn(BOARD_DIRECTIONS, key)) return null;
  const [dx, dy] = BOARD_DIRECTIONS[key];
  const limit = value => Math.max(0, Math.min(SIZE - 1, value));
  return limit(Math.floor(index / SIZE) + dy) * SIZE + limit(index % SIZE + dx);
}

const displayedIndex = (index, reversed) => reversed ? SIZE * SIZE - 1 - index : index;

export function boardPoint(index, reversed = false) {
  index = displayedIndex(index, reversed);
  return {
    x: PAD + (index % SIZE) * STEP,
    y: PAD + Math.floor(index / SIZE) * STEP
  };
}

// Compare snapshots rather than object identity: the live game mutates its
// Uint8Array in place. Bulk restores and color swaps deliberately do not look
// like a placement, even when the total stone count happens to increase.
export function boardTransition(before, after, lastMove = -1) {
  if (!before) return { type: "initial", added: [], removed: [] };
  const added = [], removed = [];
  let changed = 0;
  for (let index = 0; index < after.length; index += 1) {
    if (before[index] === after[index]) continue;
    changed += 1;
    if (!before[index] && after[index]) added.push(index);
    else if (before[index] && !after[index]) removed.push(index);
  }
  if (changed === 1 && added.length === 1 && added[0] === lastMove) return { type: "place", added, removed };
  if (!added.length && removed.length) return { type: "undo", added, removed };
  return { type: changed ? "replace" : "none", added, removed };
}

function motionNode(boardSvg, name, attributes) {
  const element = boardSvg.ownerDocument.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function animateStonePlacement(boardSvg, index, color, reversed) {
  for (const element of boardSvg.querySelectorAll(`[data-stone="${index}"], [data-stone-texture="${index}"]`)) {
    element.style.transformBox = "fill-box";
    element.style.transformOrigin = "center";
    element.animate?.([
      { opacity: 0, transform: "translateY(-18px) scale(1.16)", offset: 0 },
      { opacity: 1, transform: "translateY(1px) scale(1.06,.92)", offset: .52 },
      { opacity: 1, transform: "translateY(-2px) scale(.985,1.015)", offset: .76 },
      { opacity: 1, transform: "translateY(0) scale(1)", offset: 1 }
    ], { duration: 390, easing: "cubic-bezier(.2,.72,.25,1)" });
  }
  if (typeof boardSvg.ownerDocument?.createElementNS !== "function") return;
  const p = boardPoint(index, reversed);
  const layer = motionNode(boardSvg, "g", { class: "stone-impact", "data-impact": index, "aria-hidden": "true" });
  const ring = motionNode(boardSvg, "circle", { cx: p.x, cy: p.y, r: 13, class: `impact-ring ${color === 1 ? "black" : "white"}` });
  const flash = motionNode(boardSvg, "circle", { cx: p.x, cy: p.y, r: 9, class: "impact-flash" });
  for (const element of [ring, flash]) { element.style.transformBox = "fill-box"; element.style.transformOrigin = "center"; }
  if (typeof ring.animate !== "function") return;
  layer.append(ring, flash); boardSvg.append(layer);
  const impact = ring.animate([{ opacity: .85, transform: "scale(.55)" }, { opacity: 0, transform: "scale(2.15)" }],
    { duration: 520, delay: 105, easing: "cubic-bezier(.16,.7,.3,1)", fill: "backwards" });
  flash.animate?.([{ opacity: .34, transform: "scale(.65)" }, { opacity: 0, transform: "scale(1.8)" }],
    { duration: 330, delay: 90, easing: "ease-out", fill: "backwards" });
  impact.finished?.then(() => layer.remove()).catch(() => {});
}

function animateStoneRemoval(boardSvg, removed, before, reversed) {
  if (typeof boardSvg.ownerDocument?.createElementNS !== "function") return;
  for (const index of removed.slice(0, 4)) {
    const p = boardPoint(index, reversed), color = before[index];
    const ghost = motionNode(boardSvg, "circle", { cx: p.x + .5, cy: p.y + 1.2, r: 14.3,
      fill: color === 1 ? "url(#blackStone)" : "url(#whiteStone)", class: "removed-stone", "data-removed-stone": index, "aria-hidden": "true" });
    ghost.style.transformBox = "fill-box"; ghost.style.transformOrigin = "center";
    if (typeof ghost.animate !== "function") continue;
    boardSvg.append(ghost);
    const animation = ghost.animate([{ opacity: .62, transform: "translateY(0) scale(1)" }, { opacity: 0, transform: "translateY(-9px) scale(.68)" }],
      { duration: 300, easing: "cubic-bezier(.4,0,.7,.3)", fill: "backwards" });
    animation.finished?.then(() => ghost.remove()).catch(() => {});
  }
}

function animateBoardTransition(boardSvg, transition, state, before) {
  const reduced = boardSvg.ownerDocument?.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (boardSvg.dataset) boardSvg.dataset.boardAction = reduced ? "reduced" : state.motion === "reset" ? "reset" : transition.type;
  if (reduced || state.motion === "reset" || state.motion === "none") return;
  if (transition.type === "place") animateStonePlacement(boardSvg, state.lastMove, state.board[state.lastMove], state.reversed);
  else if (transition.type === "undo") animateStoneRemoval(boardSvg, transition.removed, before, state.reversed);
}

export function coordinate(index) {
  const x = index % SIZE;
  const y = Math.floor(index / SIZE);
  return COLS[x] + String(SIZE - y);
}

function nearestIntersection(boardSvg, clientX, clientY, reversed) {
  const matrix = boardSvg.getScreenCTM();
  if (!matrix) return -1;
  const screenPoint = boardSvg.createSVGPoint();
  screenPoint.x = clientX;
  screenPoint.y = clientY;
  const localPoint = screenPoint.matrixTransform(matrix.inverse());
  const x = Math.round((localPoint.x - PAD) / STEP);
  const y = Math.round((localPoint.y - PAD) / STEP);
  if (x < 0 || x >= SIZE || y < 0 || y >= SIZE) return -1;
  const index = y * SIZE + x;
  const p = boardPoint(index);
  return Math.abs(localPoint.x - p.x) <= STEP * .5 && Math.abs(localPoint.y - p.y) <= STEP * .5
    ? displayedIndex(index, reversed)
    : -1;
}

function renderBoard(boardSvg, state, idPrefix) {
  const { board, lastMove, pendingIndex, hoverIndex = -1, canInteract, playerColor = 1, recommendations = [], editable = false, answerIndex = -1, uncertain = [], moveHints = [] } = state;
  const point = index => boardPoint(index, state.reversed);
  const previewFill = playerColor === 1 ? "url(#blackStone)" : "url(#whiteStone)";
  const lines = editable ? [] : winningLines(board, lastMove);
  let svg = "";
  svg += "<defs>";
  svg += '<linearGradient id="woodSurface" x1=".1" y1="0" x2=".86" y2="1"><stop offset="0" stop-color="#f0e1bb"/><stop offset=".48" stop-color="#e8d6ad"/><stop offset="1" stop-color="#deca9f"/></linearGradient>';
  svg += '<radialGradient id="blackStone" cx=".32" cy=".22" r=".8"><stop offset="0" stop-color="#686961"/><stop offset=".24" stop-color="#3a3d36"/><stop offset=".62" stop-color="#22251f"/><stop offset="1" stop-color="#10130f"/></radialGradient>';
  svg += '<radialGradient id="whiteStone" cx=".3" cy=".2" r=".86"><stop offset="0" stop-color="#fffffb"/><stop offset=".5" stop-color="#faf9f0"/><stop offset=".78" stop-color="#e9e6da"/><stop offset="1" stop-color="#c9c4b5"/></radialGradient>';
  svg += '<filter id="stoneShadow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur in="SourceAlpha" stdDeviation="1.4"/><feOffset dy="2.5"/><feComponentTransfer><feFuncA type="linear" slope=".3"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>';
  svg += "</defs>";
  svg += '<rect class="board-surface" x="23" y="23" width="574" height="574" rx="8"/>';
  svg += '<image class="wood-texture" href="./assets/board-wood.svg" xlink:href="./assets/board-wood.svg" x="23" y="23" width="574" height="574" preserveAspectRatio="none"/>';
  svg += '<rect class="board-border" x="23.5" y="23.5" width="573" height="573" rx="8"/>';

  for (let i = 0; i < SIZE; i += 1) {
    const p = PAD + i * STEP;
    svg += '<line class="grid-line" x1="' + p + '" y1="' + PAD + '" x2="' + p + '" y2="' + (PAD + (SIZE - 1) * STEP) + '"/>';
    svg += '<line class="grid-line" x1="' + PAD + '" y1="' + p + '" x2="' + (PAD + (SIZE - 1) * STEP) + '" y2="' + p + '"/>';
  }
  if (state.coordinates) {
    for (let i = 0; i < SIZE; i++) {
      const p = PAD + i * STEP;
      const column = COLS[state.reversed ? SIZE - 1 - i : i], row = state.reversed ? i + 1 : SIZE - i;
      svg += `<text class="board-coordinate" x="${p}" y="34">${column}</text><text class="board-coordinate" x="35" y="${p}">${row}</text>`;
      if (state.farCoordinates) svg += `<text class="board-coordinate" x="${p}" y="585">${column}</text><text class="board-coordinate" x="585" y="${p}">${row}</text>`;
    }
  }
  for (const x of [3, 7, 11]) {
    for (const y of [3, 7, 11]) {
      const p = point(y * SIZE + x);
      svg += '<circle class="star-point" cx="' + p.x + '" cy="' + p.y + '" r="3.2"/>';
    }
  }

  for (const line of lines) {
    const start = point(line[0]), end = point(line.at(-1));
    svg += `<line class="winning-connector" pathLength="1" x1="${start.x}" y1="${start.y}" x2="${end.x}" y2="${end.y}"/>`;
  }
  const aiming = Number.isInteger(pendingIndex) && pendingIndex >= 0 && pendingIndex < board.length && !board[pendingIndex] && canInteract && !editable;
  if (aiming) {
    const p = point(pendingIndex);
    svg += `<g class="aim-guides" aria-hidden="true"><line x1="46" y1="${p.y}" x2="574" y2="${p.y}"/><line x1="${p.x}" y1="46" x2="${p.x}" y2="574"/></g>`;
  }
  for (let index = 0; index < board.length; index += 1) {
    const p = point(index);
    if (board[index]) {
      svg += '<circle data-stone="' + index + '" data-color="' + board[index] + '" cx="' + (p.x + .5) + '" cy="' + (p.y + 1.2) + '" r="14.3" fill="' +
        (board[index] === 1 ? "url(#blackStone)" : "url(#whiteStone)") +
        '" stroke="' + (board[index] === 1 ? "rgba(0,0,0,.58)" : "rgba(105,99,86,.36)") +
        '" stroke-width=".75" filter="url(#stoneShadow)" data-view-key="stone-' + index + '"/>';
      const stoneTexture = "./assets/stone-satin.svg";
      const stoneTone = board[index] === 1 ? "black" : "white";
      svg += '<image class="stone-texture ' + stoneTone + '" data-stone-texture="' + index + '" href="' + stoneTexture + '" xlink:href="' + stoneTexture +
        '" x="' + (p.x - 14.3) + '" y="' + (p.y - 14.3) + '" width="28.6" height="28.6" preserveAspectRatio="none" data-view-key="texture-' + index + '"/>';
      if (index === lastMove) svg += '<circle class="last-ring" data-stone-color="' + board[index] + '" cx="' + p.x + '" cy="' + p.y + '" r="5.3" data-view-key="last-' + index + '"/>';
      if (!editable) continue;
    }

    if (!board[index] && hoverIndex === index && pendingIndex !== index && canInteract) {
      svg += '<circle class="hover-stone" cx="' + p.x + '" cy="' + p.y + '" r="12.3" fill="' + previewFill + '" data-view-key="hover-' + index + '"/>';
    }
    if (!board[index] && pendingIndex === index && canInteract) {
      svg += '<circle class="pending-ring" cx="' + p.x + '" cy="' + p.y + '" r="16" data-view-key="pending-ring-' + index + '"/>';
      svg += '<circle class="pending-stone" cx="' + p.x + '" cy="' + p.y + '" r="12.3" fill="' + previewFill + '" data-view-key="pending-' + index + '"/>';
    }
    if (canInteract) {
      svg += '<circle class="hit-target" cx="' + p.x + '" cy="' + p.y + '" r="17" role="button" aria-label="' + (editable ? '编辑 ' + coordinate(index) : '选择 ' + coordinate(index) + (playerColor === 1 ? ' 落黑子' : ' 落白子')) + '" tabindex="-1" data-view-key="hit-' + index + '"/>';
    }
  }
  // Rank order stays fixed even when candidates cross on the board. Updating a
  // coordinate must not detach a marker or restart its entrance animation.
  for (const [rank, move] of recommendations.slice(0, 2).entries()) {
    const index = move.index;
    if (Number.isInteger(index) && index >= 0 && index < board.length && !board[index]) {
      const p = point(index);
      svg += '<g class="recommendation-marker ' + (rank === 0 ? 'first' : 'second') + '" data-recommendation="' + index + '" data-rank="' + (rank + 1) + '" aria-label="' + (rank === 0 ? '首选 ' : '次选 ') + coordinate(index) + '">';
      svg += '<circle class="recommendation-ring" cx="' + p.x + '" cy="' + p.y + '" r="14"/>';
      svg += '<text class="recommendation-number" x="' + p.x + '" y="' + p.y + '">' + (rank + 1) + '</text></g>';
    }
  }
  for (const { index, kind } of state.tacticalMarkers ?? []) {
    if (!Number.isInteger(index) || board[index] !== 0 || !["win", "threat", "block"].includes(kind)) continue;
    const p = point(index), label = { win: "一手取胜", threat: "对方胜点", block: "封堵点" }[kind];
    svg += `<g class="tactical-point" data-tactic="${kind}" data-tactic-index="${index}" role="img" aria-label="${coordinate(index)} · ${label}" data-view-key="tactic-${index}"><circle cx="${p.x}" cy="${p.y}" r="10"/><text x="${p.x}" y="${p.y}">${kind === "win" ? "胜" : kind === "block" ? "防" : "!"}</text></g>`;
  }
  for (const [order, hint] of moveHints.slice(0, 3).entries()) {
    const index = hint.index;
    if (Number.isInteger(index) && index >= 0 && index < board.length && !editable && !board[index] && !recommendations.length) {
      const p = point(index), rank = order + 1;
      svg += `<g class="turn-hint hint-${rank}" role="img" aria-label="${hint.color === 1 ? "黑" : "白"}棋下一手候选 ${rank} ${coordinate(index)}"><title>${hint.color === 1 ? "黑" : "白"}棋下一手 · 候选 ${rank}</title><circle cx="${p.x}" cy="${p.y}" r="11.5"/><text class="turn-hint-number" x="${p.x}" y="${p.y}">${rank}</text></g>`;
    }
  }
  for (const [order, index] of [...new Set(lines.flat())].entries()) {
    const p = point(index);
    svg += `<circle class="winning-ring" data-winning-stone="${index}" cx="${p.x}" cy="${p.y}" r="17" style="--win-order:${order}" data-view-key="winner-${index}"/>`;
  }
  for (const index of uncertain) if (Number.isInteger(index) && index >= 0 && index < board.length) {
    const p = point(index); svg += `<rect class="uncertain-point" x="${p.x - 18}" y="${p.y - 18}" width="36" height="36" rx="4" data-uncertain="${index}" data-view-key="uncertain-${index}"/>`;
  }
  const answer = Number.isInteger(answerIndex) && answerIndex === lastMove && Boolean(board[answerIndex]);
  if (answer && !editable) {
    const p = point(answerIndex); svg += `<circle class="answer-ring" cx="${p.x}" cy="${p.y}" r="18" data-answer="${answerIndex}"/>`;
  }
  for (const { index, number } of state.moveLabels ?? []) {
    if (!board[index]) continue;
    const p = point(index);
    svg += `<text class="board-move-number" data-number-color="${board[index]}" x="${p.x}" y="${p.y + 1}" aria-hidden="true">${number}</text>`;
  }
  const cursor = state.keyboardCursor;
  if (canInteract && Number.isInteger(cursor?.index) && cursor.index >= 0 && cursor.index < board.length) {
    const p = point(cursor.index);
    svg += `<rect class="keyboard-point" data-keyboard-point="${cursor.index}" data-available="${Boolean(cursor.available)}" x="${p.x - 16}" y="${p.y - 16}" width="32" height="32" rx="5" aria-hidden="true"/>`;
  }
  // A dialog preview shares the page with the live board. Its SVG paint servers
  // need separate IDs so a hidden preview cannot shadow the live gradients.
  if (idPrefix) {
    svg = svg.replace(/id="(woodSurface|blackStone|whiteStone|stoneShadow)"/g, (_, id) => `id="${idPrefix}${id}"`)
      .replace(/url\(#(woodSurface|blackStone|whiteStone|stoneShadow)\)/g, (_, id) => `url(#${idPrefix}${id})`)
      .replace('class="board-surface"', `class="board-surface" style="fill:url(#${idPrefix}woodSurface)"`);
  }
  if (!boardSvg.children?.length || !boardSvg.ownerDocument?.createElementNS) {
    boardSvg.innerHTML = svg;
    if (boardSvg.ownerDocument?.createElementNS) rememberSvgViewKeys(boardSvg);
  }
  else {
    const next = boardSvg.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
    next.innerHTML = svg;
    syncSvgChildren(boardSvg, next.children);
  }
}

export function createBoardView(boardSvg, { idPrefix = "" } = {}) {
  if (!/^[a-zA-Z0-9_-]*$/.test(idPrefix)) throw new Error("无效的棋盘标识");
  fitBoardToSlot(boardSvg);
  let previousKey, previousBoard, reversed = false;
  return {
    indexForTarget(target) {
      const node = target?.closest?.(".hit-target");
      if (!node || !boardSvg.contains?.(node)) return -1;
      const match = /^hit-(\d+)$/.exec(svgViewKey(node) ?? "");
      const index = match ? Number(match[1]) : -1;
      return index >= 0 && index < SIZE * SIZE ? index : -1;
    },
    nearestIntersection(clientX, clientY) {
      return nearestIntersection(boardSvg, clientX, clientY, reversed);
    },
    render(state) {
      // Snapshot values, not array identity: live boards mutate in place.
      // Callers with extra SVG overlays include their state in overlayKey and
      // append those overlays only when render returns true.
      const key = JSON.stringify([state.board.join(""), state.lastMove, state.pendingIndex, state.hoverIndex,
        Boolean(state.canInteract), state.playerColor, Boolean(state.editable), state.answerIndex,
        (state.recommendations ?? []).slice(0, 2).map(move => move.index), state.uncertain ?? [], state.overlayKey,
        (state.moveHints ?? []).slice(0, 3).map(move => [move.index, move.color]), state.keyboardCursor, state.coordinates, state.farCoordinates, state.moveLabels,
        Boolean(state.reversed), state.tacticalMarkers]);
      if (key === previousKey) return false;
      const transition = boardTransition(previousBoard, state.board, state.lastMove);
      renderBoard(boardSvg, state, idPrefix);
      if (typeof boardSvg.querySelectorAll === "function") animateBoardTransition(boardSvg, transition, state, previousBoard);
      reversed = Boolean(state.reversed);
      previousKey = key; previousBoard = Array.from(state.board); return true;
    }
  };
}
