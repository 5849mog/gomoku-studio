// Select the same human-readable board coordinates offered to assistive technology.
export function pointSelector(index) {
  index = Number(index);
  if (!Number.isInteger(index) || index < 0 || index >= 225) throw new Error('Invalid intersection');
  const coordinate = `${'ABCDEFGHIJKLMNO'[index % 15]}${15 - Math.floor(index / 15)}`;
  return `.hit-target:is([aria-label^="选择 ${coordinate} "],[aria-label="编辑 ${coordinate}"])`;
}
export function hintDetails(node) {
  const m = /^(黑|白)棋下一手候选 (\d+) ([A-O])(\d+)$/.exec(node.getAttribute('aria-label') || '');
  if (!m) throw new Error('Invalid accessible hint label');
  return { color: m[1] === '黑' ? 1 : 2, rank: Number(m[2]), index: (15 - Number(m[4])) * 15 + m[3].charCodeAt(0) - 65 };
}
