import { CELL_COUNT, outcome, validIndex } from './game-rules.js';

// Peers validate the same ordered move log. A disagreement stops play rather
// than guessing which side is correct.
export function createLanGame(myColor) {
  if (![1, 2].includes(myColor)) throw new Error('执色无效');
  const board = new Uint8Array(CELL_COUNT), moves = [];
  let winner = 0;
  function apply(index, color, ply) {
    if (winner || !validIndex(index) || board[index] || color !== moves.length % 2 + 1 || ply !== moves.length) {
      throw new Error('棋局不同步');
    }
    board[index] = color;
    moves.push(index);
    winner = outcome(board, index);
  }
  return {
    get board() { return board.slice(); }, get moves() { return [...moves]; },
    get winner() { return winner; }, get turn() { return moves.length % 2 + 1; },
    get myColor() { return myColor; },
    play(index) {
      const ply = moves.length;
      if (this.turn !== myColor) throw new Error('请等待对方落子');
      apply(index, myColor, ply);
      return { type: 'move', index, ply };
    },
    receive(message) {
      if (!message || message.type !== 'move' || this.turn === myColor) throw new Error('收到无效的对局消息');
      apply(message.index, 3 - myColor, message.ply);
    }
  };
}
