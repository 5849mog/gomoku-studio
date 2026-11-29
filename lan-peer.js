const CODE_PREFIX = 'WUMU1.';
const MAX_CODE = 16000;

function encode(description) {
  return CODE_PREFIX + btoa(JSON.stringify({ v: 1, type: description.type, sdp: description.sdp }))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function decode(code, expected) {
  if (typeof code !== 'string' || code.length > MAX_CODE) throw new Error('连接码无效');
  let value;
  try {
    const text = code.trim();
    const data = text.startsWith(CODE_PREFIX) ? text.slice(CODE_PREFIX.length) : '';
    if (!/^[A-Za-z0-9_-]+$/.test(data)) throw new Error();
    value = JSON.parse(atob(data.replaceAll('-', '+').replaceAll('_', '/')));
  } catch { throw new Error('连接码无效，请完整复制'); }
  if (value?.v !== 1 || value.type !== expected || typeof value.sdp !== 'string' || value.sdp.length > MAX_CODE) {
    throw new Error(expected === 'offer' ? '请粘贴邀请方的连接码' : '请粘贴加入方的回复码');
  }
  return { type: value.type, sdp: value.sdp };
}
function waitForIce(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('连接信息生成超时，请重试')), 12000);
    function finish(error) { clearTimeout(timer); pc.removeEventListener('icegatheringstatechange', change); error ? reject(error) : resolve(); }
    function change() { if (pc.iceGatheringState === 'complete') finish(); }
    pc.addEventListener('icegatheringstatechange', change);
    change();
  });
}

export function createLanPeer({ onOpen, onMessage, onClose }) {
  if (typeof RTCPeerConnection !== 'function') throw new Error('当前浏览器不支持设备直连');
  // No STUN, TURN, signalling service, or network request to third parties.
  const pc = new RTCPeerConnection({ iceServers: [] });
  let channel, closed = false, opened = false;
  const close = (reason, notifyPeer = false) => {
    if (closed) return;
    closed = true;
    const dispose = () => { try { channel?.close(); } finally { pc.close(); } };
    if (notifyPeer && channel?.readyState === 'open') {
      try { channel.send(JSON.stringify({ type: 'leave' })); setTimeout(dispose, 300); }
      catch { dispose(); }
    } else dispose();
    onClose?.(reason, opened);
  };
  function attach(next) {
    if (channel || closed || next.label !== 'gomoku-v1') { next.close(); return; }
    channel = next;
    channel.addEventListener('open', () => { if (!closed) { opened = true; onOpen?.(); } });
    channel.addEventListener('message', event => {
      if (closed || typeof event.data !== 'string' || event.data.length > 1024) return close('收到无效消息');
      try {
        const message = JSON.parse(event.data);
        if (message?.type === 'leave') { close('对方已结束联机'); return; }
        onMessage?.(message);
      } catch { close('棋局不同步，已停止对局'); }
    });
    channel.addEventListener('close', () => close('连接已断开'));
    channel.addEventListener('error', () => close('连接发生错误'));
  }
  pc.addEventListener('datachannel', event => attach(event.channel));
  pc.addEventListener('connectionstatechange', () => {
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) close('连接失败或已断开');
  });
  async function localCode() { await waitForIce(pc); if (closed) throw new Error('连接已关闭'); return encode(pc.localDescription); }
  return {
    async offer() { attach(pc.createDataChannel('gomoku-v1', { ordered: true })); await pc.setLocalDescription(await pc.createOffer()); return localCode(); },
    async answer(code) { await pc.setRemoteDescription(decode(code, 'offer')); await pc.setLocalDescription(await pc.createAnswer()); return localCode(); },
    async accept(code) { await pc.setRemoteDescription(decode(code, 'answer')); },
    send(value) { if (closed || channel?.readyState !== 'open') throw new Error('连接已断开'); channel.send(JSON.stringify(value)); },
    close() { close('已结束连接', true); }
  };
}
