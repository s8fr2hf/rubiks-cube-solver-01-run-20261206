# rubiks-cube-solver-01-run-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/s8fr2hf/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/s8fr2hf/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

The best Rubik's Cube solver, for the make.fun bounty. One program answers
all 10 scrambled cubes of a set, as short as it can, in the half-turn metric.

## How it works

Herbert Kociemba's two-phase algorithm, implemented here from the published
description:

- **Phase 1** drives the cube into the subgroup H (every corner and edge
  oriented, the four middle-layer edges in the middle layer) with any face
  turn, searching by iterative deepening over coordinates (corner twist, edge
  flip, slice position) with pruning tables — including a joint
  twist-plus-flip table that prunes the phase-1 tree hard.
- **Phase 2** finishes inside H with quarter turns of U and D and half turns
  of R, F, L and B only, again by iterative deepening with pruning tables
  (corner and edge permutation, slice permutation, corner parity).

Each cube is solved twice — directly, and via its inverse (whose solution,
inverted, solves the cube and often comes out shorter) — and the shorter
answer is kept. The search is budgeted by node count, never by the clock, so
two runs write byte-identical output, and the whole set finishes in a few
seconds on one CPU, well inside the 60-second wall. No dependencies, no
network.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`) for each of the 10
cubes. On the kit's practice set it scores about 692,000 of 1,000,000
(mean 692 points per cube; the house baseline scores about 585,000).

## Files

- `main.ts` — entry point: reads the cubes, solves each, writes the answers.
- `solver.mjs` — the two-phase solver: coordinates, move and pruning tables,
  and the node-budgeted search.
- `cube.mjs` — the cubie model (corners, edges, facelet strings, moves).
