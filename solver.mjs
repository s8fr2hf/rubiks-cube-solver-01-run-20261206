// Kociemba's two-phase algorithm, implemented here from the published
// description. Phase 1 drives the cube into the subgroup H (every edge and
// corner oriented, the four middle-layer edges in the middle layer) with any
// face turn; phase 2 finishes inside H with quarter turns of U and D and
// half turns of R, F, L and B only. The search is iterative-deepening DFS
// over coordinates with pruning tables, and it counts nodes, never the clock,
// so two runs on the same cube write the same bytes.
//
// Coordinates: twist (corner orientation, 3^7), flip (edge orientation,
// 2^11), slice (which four of the twelve edge slots hold the middle-layer
// edges, C(12,4) x 4!), URFtoDLF (six corners among eight slots), URtoDF
// (six edges among the eight non-slice slots, valid inside phase 2), and the
// corner parity. Move tables and pruning tables are built once at startup;
// each pruning table has its own BFS loop with the transition inlined, which
// keeps the build fast (about a second).

import { Cube } from './cube.mjs';

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 479001600];
const CNK = Array.from({ length: 13 }, () => new Array(13).fill(0));
for (let n = 0; n <= 12; n++) {
  CNK[n][0] = CNK[n][n] = 1;
  for (let k = 1; k < n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const cnk = (n, k) => (k < 0 || k > n || n < 0) ? 0 : CNK[n][k];

// ---------------------------------------------------------------- coordinates

const twistCoord = {
  size: 2187,
  which: 'cp',
  get(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; },
  set(c, v) {
    let s = 0;
    for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; s += c.co[i]; v = (v / 3) | 0; }
    c.co[7] = (3 - (s % 3)) % 3;
  },
};
const flipCoord = {
  size: 2048,
  which: 'ep',
  get(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; },
  set(c, v) {
    let s = 0;
    for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; s += c.eo[i]; v = (v / 2) | 0; }
    c.eo[11] = (2 - (s % 2)) % 2;
  },
};

// A permutation coordinate: the arrangement of `pieces` among the first
// `nSlots` slots of the cube's corner ('cp') or edge ('ep') array. The index
// is (combination rank of the occupied slots) * k! + (Lehmer code of the
// pieces in slot order). set() leaves the other slots at -1; the caller
// fills them in.
function permCoord(pieces, nSlots, which) {
  const k = pieces.length;
  const size = cnk(nSlots, k) * FACT[k];
  return {
    size,
    which,
    get(c) {
      const st = c[which];
      const pos = [];
      const ord = [];
      for (let s = 0; s < nSlots; s++) {
        const p = st[s];
        if (p >= 0 && pieces.indexOf(p) >= 0) { pos.push(s); ord.push(p); }
      }
      let a = 0;
      for (let i = 0; i < k; i++) a += cnk(pos[i], i + 1);
      let b = 0;
      const rem = pieces.slice();
      for (let j = 0; j < k; j++) {
        const ix = rem.indexOf(ord[j]);
        b = b * (k - j) + ix;
        rem.splice(ix, 1);
      }
      return a * FACT[k] + b;
    },
    set(c, idx) {
      const st = c[which];
      const b0 = idx % FACT[k];
      let a = (idx / FACT[k]) | 0;
      const pos = new Array(k);
      for (let i = k - 1; i >= 0; i--) {
        let e = i;
        while (cnk(e + 1, i + 1) <= a) e++;
        pos[i] = e;
        a -= cnk(e, i + 1);
      }
      const rem = pieces.slice();
      const ord = new Array(k);
      let bb = b0;
      for (let j = 0; j < k; j++) {
        const f = FACT[k - 1 - j];
        const ix = (bb / f) | 0;
        bb %= f;
        ord[j] = rem[ix];
        rem.splice(ix, 1);
      }
      for (let s = 0; s < nSlots; s++) st[s] = -1;
      for (let j = 0; j < k; j++) st[pos[j]] = ord[j];
      return c;
    },
  };
}

const frtobrCoord = permCoord([8, 9, 10, 11], 12, 'ep'); // slice edges: 495 x 24
const urftodlfCoord = permCoord([0, 1, 2, 3, 4, 5], 8, 'cp'); // 20160
const urtodfCoord = permCoord([0, 1, 2, 3, 4, 5], 8, 'ep'); // 20160, phase 2 only

// ---------------------------------------------------------------- tables

const ALL18 = Array.from({ length: 18 }, (_, m) => m);
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const P2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_P2 = new Uint8Array(18);
for (const m of P2) IS_P2[m] = 1;

let T = null;

// Fill the slots a coordinate's set() left at -1 with the remaining pieces
// in increasing order; a coordinate's transition under a move does not depend
// on where the untracked pieces sit.
function complete(cube, which) {
  const st = cube[which];
  const used = new Set();
  for (let s = 0; s < st.length; s++) if (st[s] >= 0) used.add(st[s]);
  let next = 0;
  for (let s = 0; s < st.length; s++) {
    if (st[s] === -1) {
      while (used.has(next)) next++;
      st[s] = next;
      used.add(next);
    }
  }
}

// Move table of a coordinate: for every value and every move in `moves`,
// the value after the move. Built by decoding the value into a cube, turning
// it, and reading the coordinate back; a coordinate's transition depends only
// on itself, so the other pieces may sit anywhere (here: solved order).
// NOTE: the URtoDF coordinate is only meaningful inside phase 2, where the
// six tracked edges stay in the eight U/D slots, so it is built for the
// phase-2 moves only; the other coordinates take all 18 moves.
function buildMoveTable(coord, moves) {
  const table = new Int32Array(coord.size * 18);
  const cube = new Cube();
  for (let i = 0; i < coord.size; i++) {
    cube.reset();
    coord.set(cube, i);
    complete(cube, coord.which);
    const base = i * 18;
    for (let f = 0; f < 6; f++) {
      cube.quarter(f);
      if (moves.indexOf(f * 3) >= 0) table[base + f * 3] = coord.get(cube);
      cube.quarter(f);
      if (moves.indexOf(f * 3 + 1) >= 0) table[base + f * 3 + 1] = coord.get(cube);
      cube.quarter(f);
      if (moves.indexOf(f * 3 + 2) >= 0) table[base + f * 3 + 2] = coord.get(cube);
      cube.quarter(f); // fourth quarter turn restores the cube
    }
  }
  return table;
}

// Pruning table over (twist, flip) pairs, BFS from the solved pair.
function buildTwistFlipPrune(twistMove, flipMove) {
  const N = 2187 * 2048;
  const table = new Uint8Array(N).fill(255);
  const queue = new Int32Array(N);
  table[0] = 0;
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    const tw = (i / 2048) | 0;
    const fl = i - tw * 2048;
    const twBase = tw * 18;
    const flBase = fl * 18;
    for (let m = 0; m < 18; m++) {
      const j = twistMove[twBase + m] * 2048 + flipMove[flBase + m];
      if (table[j] === 255) { table[j] = d; queue[tail++] = j; }
    }
  }
  return table;
}

// Pruning table over (orientation, slice position) pairs, BFS from the
// solved slice position (494: the four slice edges in slots 8..11).
function buildOrientSlicePrune(orientMove, orientSize, slicePosMove) {
  const N = orientSize * 495;
  const table = new Uint8Array(N).fill(255);
  const queue = new Int32Array(N);
  table[494] = 0;
  let head = 0;
  let tail = 0;
  queue[tail++] = 494;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    const o = (i / 495) | 0;
    const s = i - o * 495;
    const oBase = o * 18;
    const sBase = s * 18;
    for (let m = 0; m < 18; m++) {
      const j = orientMove[oBase + m] * 495 + slicePosMove[sBase + m];
      if (table[j] === 255) { table[j] = d; queue[tail++] = j; }
    }
  }
  return table;
}

// Pruning table over (permutation, slice permutation, corner parity) inside
// phase 2, BFS from the solved state. `permMove` is the coordinate's move
// table; only phase-2 moves are used.
function buildPhase2Prune(permMove, slicePermMove) {
  const N = 20160 * 24 * 2;
  const table = new Uint8Array(N).fill(255);
  const queue = new Int32Array(N);
  table[0] = 0;
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    const parity = i & 1;
    const rest = i >> 1;
    const slice = rest % 24;
    const c = (rest / 24) | 0;
    const cBase = c * 18;
    const sBase = slice * 18;
    for (let k = 0; k < P2.length; k++) {
      const m = P2[k];
      const j = (permMove[cBase + m] * 24 + slicePermMove[sBase + m]) * 2 + (parity ^ (m % 3 === 1 ? 0 : 1));
      if (table[j] === 255) { table[j] = d; queue[tail++] = j; }
    }
  }
  return table;
}

export function initTables() {
  if (T) return;
  const twistMove = buildMoveTable(twistCoord, ALL18);
  const flipMove = buildMoveTable(flipCoord, ALL18);
  const frtobrMove = buildMoveTable(frtobrCoord, ALL18);
  const urftodlfMove = buildMoveTable(urftodlfCoord, ALL18);
  const urtodfMove = buildMoveTable(urtodfCoord, P2);
  // Slice position (0..494) after a move: the FRtoBR value's /24 part, which
  // does not depend on the slice permutation, so read it off with perm 0.
  const slicePosMove = new Int32Array(495 * 18);
  for (let s = 0; s < 495; s++)
    for (let m = 0; m < 18; m++)
      slicePosMove[s * 18 + m] = (frtobrMove[s * 24 * 18 + m] / 24) | 0;
  // Slice permutation (0..23) after a phase-2 move: inside phase 2 the slice
  // position stays at the solved one (494), so the FRtoBR value is
  // 494*24 + the permutation.
  const slicePermMove = new Int32Array(24 * 18);
  for (let s = 0; s < 24; s++)
    for (let m = 0; m < 18; m++)
      slicePermMove[s * 18 + m] = frtobrMove[(494 * 24 + s) * 18 + m] % 24;
  // A third, independent lower bound on the phase-1 distance, which prunes
  // the phase-1 search tree substantially.
  const pruneTwistFlip = buildTwistFlipPrune(twistMove, flipMove);
  // Phase 1's target is the solved slice position (494), not 0: with the
  // combination ranking above, the solved cube's slice edges sit in slots
  // 8..11, which ranks 494. So the phase-1 pruning tables BFS from there.
  const pruneTwist = buildOrientSlicePrune(twistMove, 2187, slicePosMove);
  const pruneFlip = buildOrientSlicePrune(flipMove, 2048, slicePosMove);
  const pruneCorner2 = buildPhase2Prune(urftodlfMove, slicePermMove);
  const pruneEdge2 = buildPhase2Prune(urtodfMove, slicePermMove);
  T = { twistMove, flipMove, urftodlfMove, urtodfMove, slicePosMove, slicePermMove, pruneTwist, pruneFlip, pruneTwistFlip, pruneCorner2, pruneEdge2 };
}

// Moves allowed after a move of face `last` (6 = none): never the same face
// twice, and of an opposite pair only the order U->D, R->L, F->B, which keeps
// each move string in exactly one spelling.
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  const l1 = [];
  for (let f = 0; f < 6; f++) {
    if (last <= 5 && (f === last || f === last - 3)) continue;
    for (let p = 0; p < 3; p++) l1.push(f * 3 + p);
  }
  NEXT1.push(l1);
  NEXT2.push(P2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));
}

// ---------------------------------------------------------------- the search

// Solves `cube` and returns the move list found, or null. Two passes: the
// first secures a solution of at most `maxLength` moves (phase 2 uncapped,
// stop at the first one); the second keeps looking for shorter ones until
// `nodes` search nodes are spent, abandoning any single phase-2 attempt
// after `p2Cap` nodes so one hard phase-1 solution cannot eat the whole
// budget. Node counts only: no clock, no randomness.
export function solveCube(cube, { nodes: nodeBudget = 3000000, p2Cap = 40000, maxLength = 22 } = {}) {
  initTables();
  const flip0 = flipCoord.get(cube);
  const twist0 = twistCoord.get(cube);
  const slice0 = (frtobrCoord.get(cube) / 24) | 0;

  const { twistMove, flipMove, urftodlfMove, urtodfMove, slicePosMove, slicePermMove,
    pruneTwist, pruneFlip, pruneTwistFlip, pruneCorner2, pruneEdge2 } = T;

  const path = new Int8Array(64);
  const work = new Cube();
  let best = null;
  let bestLen = maxLength + 1;
  let nodes = 0;
  let limit = 0;
  let stop = false;
  let p2CapNow = Infinity;
  let p2spent = 0;
  let p2abort = false;

  function dist1(flip, twist, slice) {
    let d = pruneFlip[flip * 495 + slice];
    const b = pruneTwist[twist * 495 + slice];
    if (b > d) d = b;
    const c = pruneTwistFlip[twist * 2048 + flip];
    if (c > d) d = c;
    return d;
  }
  function dist2(urtodf, urftodlf, slice, parity) {
    const a = pruneEdge2[(urtodf * 24 + slice) * 2 + parity];
    const b = pruneCorner2[(urftodlf * 24 + slice) * 2 + parity];
    return a > b ? a : b;
  }

  // Phase 2: iterative deepening from `depth` (absolute) for `togo` moves.
  function phase2(depth, togo, urtodf, urftodlf, slice, parity, last) {
    if (++nodes > limit) { stop = true; return false; }
    if (++p2spent > p2CapNow) { p2abort = true; return false; }
    if (togo === 0) return urtodf === 0 && urftodlf === 0 && slice === 0 && parity === 0;
    if (dist2(urtodf, urftodlf, slice, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        urtodfMove[urtodf * 18 + m],
        urftodlfMove[urftodlf * 18 + m],
        slicePermMove[slice * 18 + m],
        parity ^ (m % 3 === 1 ? 0 : 1),
        (m / 3) | 0)) return true;
      if (stop || p2abort) return false;
    }
    return false;
  }

  // Try to complete a phase-1 solution of length d1. Returns true when the
  // best solution improved.
  function tryPhase2(d1) {
    work.copyFrom(cube);
    for (let i = 0; i < d1; i++) work.turn(path[i]);
    const urftodlf = urftodlfCoord.get(work);
    const urtodf = urtodfCoord.get(work);
    const slice = frtobrCoord.get(work) % 24;
    const parity = work.cornerParity();
    const d2min = dist2(urtodf, urftodlf, slice, parity);
    if (d1 + d2min >= bestLen) return false;
    p2spent = 0;
    p2abort = false;
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, slice, parity, d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return true;
      }
      if (stop || p2abort) return false;
    }
    return false;
  }

  // Phase 1: iterative-deepening DFS to `togo` moves.
  function phase1(depth, togo, flip, twist, slice, last) {
    if (stop) return;
    if (++nodes > limit) { stop = true; return; }
    if (togo === 0) {
      // A phase-1 prefix ending in a phase-2 move is skipped: phase-2 moves
      // keep the cube inside H, so the shorter prefix is in H too and gets
      // its own tryPhase2 at a smaller depth.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IS_P2[path[depth - 1]])) tryPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        flipMove[flip * 18 + m],
        twistMove[twist * 18 + m],
        slicePosMove[slice * 18 + m],
        (m / 3) | 0);
      if (stop) return;
    }
  }

  function runPass(d1max, cap, allowance) {
    limit = nodes + allowance;
    stop = false;
    p2CapNow = cap ? p2Cap : Infinity;
    for (let d1 = 0; d1 <= d1max && !stop; d1++) {
      if (d1 >= bestLen) break;
      phase1(0, d1, flip0, twist0, slice0, 6);
      if (best !== null && !cap) return;
    }
  }

  // Pass 1: secure a solution.
  runPass(maxLength, false, Math.min(2000000, nodeBudget));
  if (best === null) runPass(maxLength + 1, true, Math.max(0, nodeBudget - nodes));
  if (best === null) return null;
  // Pass 2: spend the rest of the budget looking for shorter ones.
  const remaining = nodeBudget - nodes;
  if (remaining > 0) runPass(bestLen - 1, true, remaining);
  return best;
}
