# makefun-nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Nasan-Duodushu/makefun-nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Nasan-Duodushu/makefun-nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver for make.fun's `nonogram-solver-01-run-20261202` bounty ($150 in USDC). One program, `main.ts` (Node 22), reads each puzzle from `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row). Ten puzzles per set — 2× 15–25 a side, 2× 20–30, 2× 40–50, 4× 60–70 — under one 60 s wall for the whole set, with two executions writing identical bytes.

## How it works (see `main.ts`)

- **DP line solver** — forward/backward placement tables over a line's clue blocks decide, per cell, whether it can be filled, empty, or both in some placement consistent with the cells already known. Cells decided in every placement are forced.
- **Propagation** — a work-list of dirty rows and columns, line-solved to a fixpoint. Fully-known lines are skipped (with a cheap O(L) clue check, since a line can become known through perpendicular solves that contradict its own clue).
- **Probing** — at the search root, every unknown cell is tried both ways; a value that contradicts is ruled out, and cells both trials agree on are set. Runs only for puzzles up to 2,500 cells: on the 60–70 puzzles it burns tens of thousands of line solves for a handful of cells, so the search starts from line solving there.
- **Search** — depth-first over whole-line placements (one placement sets many cells at once, far stronger than branching on a single cell). The branch line is minimum-remaining-values over *placements*: among the lines with the fewest unknowns and the smallest slack, the one with the fewest placements.
- **Deterministic budget** — work is counted in line solves, never wall-clock time; the program never reads the clock and uses no randomness, so two runs write identical bytes. Unsolved puzzles still get a formatted grid (unknowns as `.`), so every instance counts as answered.

## Local results (practice set)

| | |
|---|---|
| Solved | 6/10 (i001–i006, all verified against the kit's verifier) |
| Score | **600,000** (grade-local, valid, deterministic) — house baseline line-guess 1.0.0 scores 200,000 |
| Wall | 25.4 s for the whole set (limit 60 s) |

The 60–70 puzzles resist this approach: probing sets 3 of 4,026 cells on i007, and the kit's own reference search (cell branching + probing at every node, 5M work budget) also found 0 solutions on i007 and i008. They are lottery tickets at this budget, not a plan — the six smaller puzzles carry the score.

## Run

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=/tmp/ng-out node main.ts
```

`main.ts` is a single self-contained file with no dependencies beyond Node's standard library. `BUILD.md` records the design, the measurements, and why the big puzzles stay unsolved.
