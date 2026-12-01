import { createBoardView } from './board-view.js';
import { createLanGame } from './lan-game.js';
import { createLanPeer } from './lan-peer.js';
import { createInputPolicy } from './input-policy.js';

const $ = selector => document.querySelector(selector);
const board = $('#lanBoard'), view = createBoardView(board);
const inputPolicy = createInputPolicy();
const compatibility = $('#lanInputCompatibility');
compatibility.setAttribute('aria-checked', String(inputPolicy.compatible));
compatibility.addEventListener('click', () => {
  inputPolicy.setCompatible(!inputPolicy.compatible);
  compatibility.setAttribute('aria-checked', String(inputPolicy.compatible));
});
let peer, game, role, connected = false, generation = 0, cursor = 112, working = false;
const colorName = color => color === 1 ? '黑棋' : '白棋';
function render() {
  const snapshot = game?.board ?? new Uint8Array(225), moves = game?.moves ?? [];
  const canPlay = Boolean(connected && game && !game.winner && game.turn === game.myColor);
  view.render({ board: snapshot, lastMove: moves.at(-1) ?? -1, pendingIndex: -1, canInteract: canPlay,
    playerColor: game?.myColor ?? 1, coordinates: true,
    ...(document.activeElement === board && canPlay ? { keyboardCursor: { index: cursor, available: !snapshot[cursor] } } : {}) });
  board.setAttribute('aria-disabled', String(!canPlay));
  $('#turn').textContent = game ? `${moves.length} 手` : '';
  if (connected && game) {
    $('#status').textContent = game.winner === 3 ? '平局' : game.winner ? `${colorName(game.winner)}获胜` : canPlay ? '轮到你落子' : '等待对方落子';
  }
}
function reset(message = '') {
  generation++; peer?.close(); peer = undefined; game = undefined; role = undefined; connected = false; working = false;
  document.body.classList.remove('lan-playing');
  $('#setup').hidden = false; $('#connected').hidden = true; $('#exchange').hidden = true;
  $('#outgoing').value = ''; $('#incoming').value = ''; $('#message').textContent = message;
  $('#host').disabled = $('#join').disabled = $('#submit').disabled = false;
  $('#status').textContent = '先连接另一位玩家'; render();
}
function newPeer(myColor) {
  const id = ++generation;
  game = createLanGame(myColor);
  return createLanPeer({
    onOpen() {
      if (id !== generation) return;
      connected = true; $('#setup').hidden = true; $('#connected').hidden = false;
      document.body.classList.add('lan-playing');
      $('#identity').textContent = `你执${colorName(game.myColor)}`; render();
    },
    onMessage(message) { if (id !== generation || !connected) throw new Error('无效状态'); game.receive(message); render(); },
    onClose(reason, wasOpen) {
      if (id !== generation) return;
      connected = false; $('#setup').hidden = false; $('#connected').hidden = true; $('#exchange').hidden = true;
      document.body.classList.remove('lan-playing');
      $('#host').disabled = $('#join').disabled = false;
      $('#message').textContent = `${reason}。${wasOpen ? '本局已结束，可重新创建对局。' : '请检查网络后重新尝试。'}`;
      $('#status').textContent = '连接已结束'; render();
    }
  });
}
async function action(fn) {
  if (working) return;
  working = true; $('#host').disabled = $('#join').disabled = $('#submit').disabled = true;
  const current = generation;
  try { await fn(); }
  catch (error) { if (current === generation) $('#message').textContent = error?.message || '连接失败，请重试'; }
  finally { if (current === generation) { working = false; $('#host').disabled = $('#join').disabled = $('#submit').disabled = false; } }
}
$('#host').onclick = () => {
  reset(); role = 'host';
  try { peer = newPeer(1); } catch (error) { reset(error.message); return; }
  $('#exchange').hidden = false; $('#instructions').textContent = '把邀请发给朋友，收到回复码后粘贴在下方。';
  $('#outLabel').textContent = '你的邀请码'; $('#inLabel').textContent = '朋友的回复码'; $('#submit').textContent = '完成连接';
  $('#incoming').hidden = $('#inLabel').hidden = $('#submit').hidden = false;
  $('#share').hidden = true; $('#message').textContent = '正在生成邀请码…';
  void action(async () => { const code = await peer.offer(); $('#outgoing').value = code; $('#share').hidden = !navigator.share; $('#message').textContent = '邀请码已生成。'; });
};
$('#join').onclick = () => {
  const incoming = $('#incoming').value;
  reset(); role = 'guest';
  try { peer = newPeer(2); } catch (error) { reset(error.message); return; }
  $('#exchange').hidden = false; $('#instructions').textContent = '粘贴朋友的邀请码，生成回复码后发回给朋友。';
  $('#outLabel').textContent = '你的回复码'; $('#inLabel').textContent = '朋友的邀请码'; $('#submit').textContent = '生成回复码';
  $('#incoming').hidden = $('#inLabel').hidden = $('#submit').hidden = false;
  $('#incoming').value = incoming; $('#outgoing').value = ''; $('#share').hidden = true;
};
$('#submit').onclick = () => void action(async () => {
  const code = $('#incoming').value.trim();
  if (!code) throw new Error('请先粘贴对方的连接码');
  if (role === 'guest') {
    const answer = await peer.answer(code); $('#outgoing').value = answer;
    $('#share').hidden = !navigator.share;
    $('#instructions').textContent = '把回复码发回给朋友，等待对方完成连接。';
    $('#incoming').hidden = $('#inLabel').hidden = $('#submit').hidden = true;
    $('#message').textContent = '回复码已生成，等待对方连接。';
  } else { await peer.accept(code); $('#message').textContent = '正在建立连接，请稍候…'; }
});
$('#copy').onclick = async () => {
  const output = $('#outgoing');
  if (!output.value) { $('#message').textContent = '连接码还没有生成。'; return; }
  try { await navigator.clipboard.writeText(output.value); $('#message').textContent = '已复制，请发给对方。'; }
  catch { output.focus(); output.select(); $('#message').textContent = '请长按或使用复制命令复制选中的连接码。'; }
};
$('#share').onclick = async () => {
  const description = role === 'host' ? '一起下五子棋：把这段邀请码粘贴到五目「加入对局」中。' : '请把这段回复码粘贴到你的五目邀请页面。';
  try { await navigator.share({ title: '五目联机连接码', text: description + '\n' + $('#outgoing').value }); }
  catch { /* A dismissed share sheet is not an error. */ }
};
$('#cancel').onclick = () => reset('已取消连接。');
$('#disconnect').onclick = () => reset('已结束联机。');
function play(index) {
  if (!connected || !game || game.winner || game.turn !== game.myColor) return;
  if (!Number.isInteger(index) || index < 0 || index >= 225 || game.board[index]) return;
  try { const message = game.play(index); peer.send(message); render(); }
  catch (error) { peer?.close(); $('#message').textContent = error.message; }
}
board.addEventListener('click', event => {
  if (!inputPolicy.accepts(event)) { if (connected) $('#status').textContent = '未执行模拟输入；如需辅助设备，请开启辅助输入兼容'; return; }
  const target = view.indexForTarget(event.target);
  const index = target >= 0 ? target : view.nearestIntersection(event.clientX, event.clientY);
  play(index);
});
board.addEventListener('keydown', event => {
  if (!inputPolicy.accepts(event)) return;
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -15, ArrowDown: 15 }[event.key];
  if (delta !== undefined) {
    event.preventDefault();
    if ((delta === -1 && cursor % 15 === 0) || (delta === 1 && cursor % 15 === 14)) return;
    cursor = Math.max(0, Math.min(224, cursor + delta)); render();
  } else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); play(cursor); }
});
board.addEventListener('focus', render); board.addEventListener('blur', render);
window.addEventListener('pagehide', () => peer?.close());
render();
