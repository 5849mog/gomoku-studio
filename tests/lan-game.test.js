import test from 'node:test';
import assert from 'node:assert/strict';
import { createLanGame } from '../lan-game.js';

test('two peers alternate, reach the same five-in-a-row result and stop', () => {
  const black = createLanGame(1), white = createLanGame(2);
  for (const [player, peer, index] of [[black,white,0],[white,black,15],[black,white,1],[white,black,16],[black,white,2],[white,black,17],[black,white,3],[white,black,18],[black,white,4]]) {
    peer.receive(player.play(index));
    assert.deepEqual(player.board, peer.board);
  }
  assert.equal(black.winner, 1); assert.equal(white.winner, 1);
  assert.throws(() => white.play(19));
});

test('rejects wrong turns, occupied points, stale and malformed messages', () => {
  const black = createLanGame(1), white = createLanGame(2);
  assert.throws(() => white.play(1));
  const move = black.play(112); white.receive(move);
  assert.throws(() => white.receive(move));
  assert.throws(() => white.play(112));
  assert.throws(() => black.receive({type:'move',ply:0,index:1}));
  assert.throws(() => black.receive({type:'move',ply:1,index:225}));
  assert.throws(() => black.receive({type:'move',ply:1,index:1.5}));
  assert.deepEqual(black.board, white.board);
  black.receive(white.play(113)); assert.deepEqual(black.board, white.board);
});
