// Nonogram solver: DP line solving + propagation + probing + placement-branching search.
//
// Design (written from the standard techniques the contest names — line solving by
// dynamic programming, probing, backtracking — in my own structure and code):
//   * solveLine: for one line, forward/backward placement tables over its clue blocks
//     decide, per cell, whether it can be filled, empty, or both in some placement
//     consistent with the cells already known. Cells decided in every placement are forced.
//   * propagate: a work-list of dirty rows/columns, line-solved until nothing moves.
//   * probe: at a stuck node, try every unknown cell both ways; a value that contradicts
//     is ruled out, and cells both trials agree on are set. (pbnsolve-style probing.)
//   * search: depth-first; branch on the whole placement of the line with the
//     FEWEST PLACEMENTS (minimum-remaining-values over placements, not cells:
//     a line with 3 unknowns can still have 30 placements), which prunes the
//     tree far harder than branching on the line with the fewest unknowns.
//   * Budget is counted in line solves, never in wall-clock time, so two executions of
//     the same set write identical bytes. Unsolved puzzles still get a formatted grid
//     (unknowns as '.') so every instance counts as answered.
//   * Speed: solveLine reuses one scratch buffer per propagation (no per-call allocation),
//     fully-known lines are skipped (with a cheap O(L) clue check), and probing runs
//     only at the search root and only for puzzles up to 2500 cells — on the big ones
//     it burns tens of thousands of line solves for a handful of cells, so the search
//     starts from line solving there.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------- parsing
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

// ------------------------------------------------- reusable scratch space
// One scratch buffer for the whole run, grown lazily: propagate calls are
// sequential (never nested), so a single shared buffer is safe.
let SCRATCH = null;
function getScratch(maxLen, maxBlocks) {
  if (
    !SCRATCH ||
    SCRATCH.eb.length < maxLen + 1 ||
    SCRATCH.fwd.length < (maxBlocks + 1) * (maxLen + 1) ||
    SCRATCH.bwd.length < (maxBlocks + 1) * (maxLen + 2)
  ) {
    SCRATCH = makeScratch(maxLen, maxBlocks);
  }
  return SCRATCH;
}

// One buffer per propagation, reused by every solveLine call in it: line solving
// allocates nothing per call, which is what makes thousands of nodes affordable.
function makeScratch(maxLen, maxBlocks) {
  return {
    eb: new Int32Array(maxLen + 1),
    fb: new Int32Array(maxLen + 1),
    fwd: new Uint8Array((maxBlocks + 1) * (maxLen + 1)),
    bwd: new Uint8Array((maxBlocks + 1) * (maxLen + 2)),
    canEmpty: new Uint8Array(maxLen),
    fillMark: new Int32Array(maxLen + 1),
  };
}

// ------------------------------------------------------- one line, exactly
// Solve one line against its clue. `cells` holds UNKNOWN/FILLED/EMPTY for the line,
// `out` receives the forced value per cell (UNKNOWN where both values stay possible).
// Returns false when no placement of the blocks fits the known cells. `S` is scratch.
function solveLine(cells, clue, out, S) {
  const L = cells.length;
  const k = clue.length;
  const { eb: emptyBefore, fb: filledBefore, fwd, bwd, canEmpty, fillMark } = S;
  // Prefix counts so "no EMPTY/FILLED in [a, b)" is O(1).
  emptyBefore[0] = 0;
  filledBefore[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (cells[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (cells[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;

  // fwd[j][i]: blocks 0..j-1 fit inside cells [0, i). bwd[j][i]: blocks j..k-1 fit in [i, L).
  const W1 = L + 1;
  fwd.fill(0, 0, (k + 1) * W1);
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    for (let i = 1; i <= L; i++) {
      let ok = fwd[j * W1 + i - 1] === 1 && cells[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && cells[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
      }
      fwd[j * W1 + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  const W2 = L + 2;
  bwd.fill(0, 0, (k + 1) * W2);
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    for (let i = L - 1; i >= 0; i--) {
      let ok = cells[i] !== FILLED && bwd[j * W2 + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && cells[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      }
      bwd[j * W2 + i] = ok ? 1 : 0;
    }
  }

  // A cell can be empty when some split of the blocks leaves it out.
  canEmpty.fill(0, 0, L);
  for (let c = 0; c < L; c++) {
    if (cells[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // A cell can be filled when some block covers it in a placement that fits both sides.
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && cells[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && cells[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ------------------------------------------------------------ propagation
// Line-solve dirty rows/columns to a fixed point. Returns 'solved' | 'stuck' |
// 'contradiction'. `work` counts line solves; it stops at the budget with 'stuck'.
// `budget` is an absolute cap on work.count (shared across the whole puzzle).
// Whether a fully-known line's cells match its clue exactly (O(L) direct check,
// used when a line became known through perpendicular solves so it still gets
// a consistency verdict without paying for a full line solve).
function lineMatches(cells, clue) {
  let j = 0;
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) {
      if (j >= clue.length || clue[j] !== run) return false;
      j++;
      run = 0;
    }
  }
  if (run > 0) {
    if (j >= clue.length || clue[j] !== run) return false;
    j++;
  }
  return j === clue.length;
}

function propagate(puzzle, grid, budget, work, dirtyRows = null, dirtyCols = null) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const maxBlocks = Math.max(1, ...rows.map((r) => r.length), ...cols.map((c) => c.length));
  const S = getScratch(Math.max(W, H), maxBlocks);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      // A fully-known line was already verified consistent when it became known;
      // re-solving it changes nothing and costs a line solve. It still gets a
      // cheap clue check: it may have become known through perpendicular solves
      // that contradict its own clue.
      if (unknown === 0) {
        if (!lineMatches(rowBuf, rows[y])) return { status: 'contradiction', work: work.count };
        continue;
      }
      if (++work.count > budget) return { status: 'stuck', work: work.count };
      if (!solveLine(rowBuf, rows[y], rowOut, S)) return { status: 'contradiction', work: work.count };
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) {
        if (!lineMatches(colBuf, cols[x])) return { status: 'contradiction', work: work.count };
        continue;
      }
      if (++work.count > budget) return { status: 'stuck', work: work.count };
      if (!solveLine(colBuf, cols[x], colOut, S)) return { status: 'contradiction', work: work.count };
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN) return { status: 'stuck', work: work.count };
  }
  return { status: verify(puzzle, grid) ? 'solved' : 'contradiction', work: work.count };
}

function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const lineClue = (cells) => {
    const out = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) {
        out.push(run);
        run = 0;
      }
    }
    if (run > 0) out.push(run);
    return out;
  };
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!same(lineClue(Array.from({ length: H }, (_, y) => grid[y * W + x])), cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------- probing
// Try one cell set to one value, propagated on a copy. Returns the copy's status.
function trial(puzzle, grid, cell, value, budget, work) {
  const g = grid.slice();
  g[cell] = value;
  const { width: W, height: H } = puzzle;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  const r = propagate(puzzle, g, budget, work, dr, dc);
  return { grid: g, status: r.status };
}

// Probing to a fixed point: every unknown cell tried both ways; a contradicting
// value is ruled out, and cells both trials agree on are set. Returns the status.
function probe(puzzle, grid, budget, work) {
  let r = propagate(puzzle, grid, budget, work);
  if (r.status !== 'stuck' || work.count > budget) return r.status;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work.count > budget) return 'stuck';
      const a = trial(puzzle, grid, cell, FILLED, budget, work);
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      const b = trial(puzzle, grid, cell, EMPTY, budget, work);
      if (work.count > budget) return 'stuck';
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      let changed = false;
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          const rr = propagate(puzzle, grid, budget, work);
          if (rr.status !== 'stuck') return rr.status;
        }
      }
      if (changed) moved = true;
    }
  }
  return 'stuck';
}

// ------------------------------------------------- placements of one line
// Every placement of a line's blocks consistent with its known cells, as an array
// of filled-cell index lists. Stops at `cap` placements (too many to branch on).
function linePlacements(cells, clue, cap) {
  const L = cells.length;
  const k = clue.length;
  const out = [];
  const filledBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) filledBefore[i + 1] = filledBefore[i] + (cells[i] === FILLED ? 1 : 0);
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
  const suffix = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) suffix[j] = suffix[j + 1] + clue[j] + (j + 1 < k ? 1 : 0);
  const acc = [];
  const rec = (j, pos) => {
    if (out.length >= cap) return;
    if (j === k) {
      // pos can be L+1 when the last block ends exactly at the line's end.
      if (noFilled(Math.min(pos, L), L)) out.push(acc.slice());
      return;
    }
    const len = clue[j];
    const last = L - suffix[j];
    for (let s = pos; s + len <= L && s <= last; s++) {
      if (!noFilled(pos, s)) break;
      let blocked = false;
      for (let c = s; c < s + len; c++) {
        if (cells[c] === EMPTY) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      if (s + len < L && cells[s + len] === FILLED) continue;
      for (let c = s; c < s + len; c++) acc.push(c);
      rec(j + 1, s + len + 1);
      acc.length -= len;
      if (out.length >= cap) return;
      if (cells[s] === FILLED) break;
    }
  };
  rec(0, 0);
  return out;
}

// ------------------------------------------------------------- the search
// Depth-first search over whole-line placements. At the root the grid is probed
// (small/medium puzzles only — see below); deeper nodes propagate only.
// Branching is minimum-remaining-values over PLACEMENTS: among the lines with
// the fewest unknowns and the smallest slack, branch on the one with the fewest
// placements. Deterministic: placements in left-to-right order.
const PROBE_MAX_CELLS = 2500;
function search(puzzle, grid, budget, work, depth) {
  const status =
    depth === 0 && puzzle.width * puzzle.height <= PROBE_MAX_CELLS
      ? probe(puzzle, grid, budget, work)
      : propagate(puzzle, grid, budget, work).status;
  if (status !== 'stuck' || work.count > budget) return status === 'solved';
  const { width: W, height: H, rows, cols } = puzzle;
  // Candidate branch lines: fewest unknowns and smallest slack (free space).
  const cands = [];
  const slack = (clue, L) => L - clue.reduce((s, v) => s + v, 0) - (clue.length > 0 ? clue.length - 1 : 0);
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0) cands.push({ isRow: true, idx: y, n, slack: slack(rows[y], W) });
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0) cands.push({ isRow: false, idx: x, n, slack: slack(cols[x], H) });
  }
  if (cands.length === 0) return false;
  const byUnknown = [...cands].sort((a, b) => a.n - b.n).slice(0, 4);
  const bySlack = [...cands].sort((a, b) => a.slack - b.slack).slice(0, 4);
  const seen = new Set();
  const shortlist = [];
  for (const c of [...byUnknown, ...bySlack]) {
    const key = (c.isRow ? 'r' : 'c') + c.idx;
    if (!seen.has(key)) {
      seen.add(key);
      shortlist.push(c);
    }
  }
  let best = null;
  let bestPlacements = null;
  for (const c of shortlist) {
    const cells = c.isRow
      ? grid.slice(c.idx * W, (c.idx + 1) * W)
      : Int8Array.from({ length: H }, (_, y) => grid[y * W + c.idx]);
    const clue = c.isRow ? rows[c.idx] : cols[c.idx];
    const placements = linePlacements(cells, clue, 96);
    if (placements.length === 0) return false;
    if (
      bestPlacements === null ||
      placements.length < bestPlacements.length ||
      (placements.length === bestPlacements.length && c.n < best.n)
    ) {
      best = c;
      bestPlacements = placements;
    }
  }
  const placements = bestPlacements;
  const bestIsRow = best.isRow;
  const bestIdx = best.idx;
  const cells = bestIsRow
    ? grid.slice(bestIdx * W, (bestIdx + 1) * W)
    : Int8Array.from({ length: H }, (_, y) => grid[y * W + bestIdx]);
  const clue = bestIsRow ? rows[bestIdx] : cols[bestIdx];
  if (placements.length >= 96) {
    // Too many placements to branch on: fall back to one cell of this line.
    let cell = -1;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === UNKNOWN) {
        cell = bestIsRow ? bestIdx * W + i : i * W + bestIdx;
        break;
      }
    }
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      if (search(puzzle, g, budget, work, depth + 1)) {
        grid.set(g);
        return true;
      }
      if (work.count > budget) return false;
    }
    return false;
  }
  for (const place of placements) {
    const g = grid.slice();
    if (bestIsRow) {
      for (let i = 0; i < cells.length; i++) g[bestIdx * W + i] = EMPTY;
      for (const c of place) g[bestIdx * W + c] = FILLED;
    } else {
      for (let i = 0; i < cells.length; i++) g[i * W + bestIdx] = EMPTY;
      for (const c of place) g[c * W + bestIdx] = FILLED;
    }
    if (search(puzzle, g, budget, work, depth + 1)) {
      grid.set(g);
      return true;
    }
    if (work.count > budget) return false;
  }
  return false;
}

// ------------------------------------------------------------------ driver
function solvePuzzle(puzzle, budget) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const work = { count: 0 };
  const solved = search(puzzle, grid, budget, work, 0);
  return { grid, solved, work: work.count };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const TOTAL_BUDGET = 750000;
const ids = readdirSync(I).sort();
const puzzles = ids.map((id) => ({ id, puzzle: parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')) }));
const totalCells = puzzles.reduce((s, p) => s + p.puzzle.width * p.puzzle.height, 0);
let remaining = TOTAL_BUDGET;
for (let i = 0; i < puzzles.length; i++) {
  const { id, puzzle } = puzzles[i];
  const cellsLeft = puzzles.slice(i).reduce((s, p) => s + p.puzzle.width * p.puzzle.height, 0);
  const share = Math.max(150000, Math.floor((remaining * puzzle.width * puzzle.height) / cellsLeft));
  const { grid, solved, work } = solvePuzzle(puzzle, share);
  remaining -= work;
  if (process.env.MAKEFUN_DEBUG) console.error(id, solved ? 'SOLVED' : 'unsolved', 'work', work);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
