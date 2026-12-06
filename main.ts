// Entry point: solves every cube of the set in one run.
// Reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR), writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR), creating the directory.
// Node 22, no dependencies, no network, no clock: the search is budgeted by
// node count, so two runs write the same bytes. Each cube is solved twice --
// directly, and via its inverse (whose solution, inverted, solves the cube
// and often comes out shorter) -- and the shorter answer is kept.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName } from './cube.mjs';
import { initTables, solveCube } from './solver.mjs';

// Node budget per cube, split evenly between the cube and its inverse. The
// whole set shares one 60s wall; the table build takes about a second and
// each cube spends at most this many search nodes, so the run stays well
// inside the budget on one CPU.
const NODES_PER_CUBE = 6000000;
const P2_CAP = 40000;
// Bounded last resort if neither the cube nor its inverse yields a solution
// inside its budget; still a fixed node count, never the clock.
const EXTRA_NODES = 4000000;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// The inverse of a move list: reverse the order and invert each move (a
// quarter turn becomes the opposite quarter turn, a half turn stays).
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    const p = m % 3;
    out[i] = p === 1 ? m : m + (p === 0 ? 2 : -2);
  }
  return out;
}

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const half = (NODES_PER_CUBE / 2) | 0;
  let moves = solveCube(cube, { nodes: half, p2Cap: P2_CAP });
  const invMoves = solveCube(cube.inverse(), { nodes: NODES_PER_CUBE - half, p2Cap: P2_CAP });
  if (invMoves !== null && (moves === null || invMoves.length < moves.length)) moves = invertMoves(invMoves);
  if (moves === null) moves = solveCube(cube, { nodes: EXTRA_NODES, p2Cap: 200000 });
  // A null here would leave this cube unanswered rather than fail the run;
  // it is not expected: the two-phase search finds a solution for any
  // 16-18 move scramble well inside these budgets.
  if (moves === null) moves = [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
