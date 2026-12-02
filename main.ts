// Nonogram solver: exact line propagation (forward/backward placement DP),
// single-cell probing, and depth-first search. Deterministic: every budget is
// counted in line solves / search nodes, never in wall-clock time, and there is
// no randomness anywhere, so two runs on the same set write identical bytes.
//
// A grid cell is 0 unknown, 1 filled, 2 empty. Clues are arrays of block lengths;
// an empty line's clue is [].

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

export function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function lineClue(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FILLED) run++;
    else if (run > 0) { out.push(run); run = 0; }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// True when a complete grid (no unknowns) satisfies every clue.
export function checkGrid(p, grid) {
  const { width: W, height: H } = p;
  for (let y = 0; y < H; y++) {
    if (!sameClue(lineClue(grid.subarray(y * W, (y + 1) * W)), p.rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!sameClue(lineClue(col), p.cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// One line, solved exactly
// ---------------------------------------------------------------------------
//
// fwd[j][i]: the first j blocks fit inside cells [0, i). bwd[j][i]: blocks
// j..k-1 fit inside cells [i, L). A cell can be empty when some split of the
// blocks puts it in a gap, and can be filled when some block placement covers
// it. A cell with neither option is a contradiction; a cell with exactly one
// is settled. `out` receives the solved line (cells it cannot settle stay
// UNKNOWN). Returns false on contradiction.

export function solveLine(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  const emptyPre = new Int32Array(L + 1);
  const filledPre = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    emptyPre[i + 1] = emptyPre[i] + (line[i] === EMPTY ? 1 : 0);
    filledPre[i + 1] = filledPre[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyPre[b] - emptyPre[a] === 0;
  const noFilled = (a, b) => filledPre[b] - filledPre[a] === 0;

  const W1 = L + 1;
  const fwd = new Uint8Array((k + 1) * W1);
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    for (let i = 1; i <= L; i++) {
      // Cell i-1 left empty, blocks 0..j-1 already placed before it.
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        // Block j-1 ends at i, occupying [s, i).
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  const W2 = L + 2;
  const bwd = new Uint8Array((k + 1) * W2);
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    for (let i = L - 1; i >= 0; i--) {
      // Cell i left empty, blocks j..k-1 placed after it.
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        // Block j starts at i, occupying [i, e).
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  // Mark every cell each block placement covers.
  const cover = new Int32Array(L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0
        ? fwd[s] === 1
        : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1
        ? bwd[k * W2 + e] === 1
        : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      cover[s]++;
      cover[e]--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += cover[c];
    const canFill = run > 0;
    let canEmpty = false;
    if (line[c] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canEmpty = true; break; }
      }
    }
    if (!canFill && !canEmpty) return false;
    out[c] = canFill && canEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point
// ---------------------------------------------------------------------------
//
// Solves dirty lines until nothing changes. `dirtyRows`/`dirtyCols` start the
// pass (all lines when omitted). `work` counts the line solves spent; hitting
// `budget` stops with status 'stuck'. Statuses: 'solved' | 'stuck' |
// 'contradiction'.

export function propagate(p, grid, budget, dirtyRows, dirtyCols) {
  const { width: W, height: H } = p;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  let work = 0;
  for (let more = true; more;) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'stuck', work };
      if (!solveLine(rowBuf, p.rows[y], rowOut)) return { status: 'contradiction', work };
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
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'stuck', work };
      if (!solveLine(colBuf, p.cols[x], colOut)) return { status: 'contradiction', work };
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { status: 'stuck', work };
  return { status: checkGrid(p, grid) ? 'solved' : 'contradiction', work };
}

// One trial: the cell set to `value` on a copy, then propagated from its own
// row and column only.
function trial(p, grid, cell, value, budget) {
  const { width: W, height: H } = p;
  const g = grid.slice();
  g[cell] = value;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  const r = propagate(p, g, budget, dr, dc);
  return { grid: g, status: r.status, work: r.work };
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------
//
// After propagation, every unknown cell is tried both ways. A value that
// contradicts is ruled out; cells both trials agree on are settled. Passes
// repeat until one moves nothing. Budget exhaustion returns 'stuck'.

export function probe(p, grid, budget) {
  const { width: W, height: H } = p;
  let work = 0;
  let r = propagate(p, grid, budget);
  work += r.work;
  if (r.status !== 'stuck' || work >= budget) return { status: r.status, work };
  for (let moved = true; moved;) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work >= budget) return { status: 'stuck', work };
      const a = trial(p, grid, cell, FILLED, budget - work);
      work += a.work;
      if (a.status === 'solved') {
        grid.set(a.grid);
        return { status: 'solved', work };
      }
      const b = trial(p, grid, cell, EMPTY, budget - work);
      work += b.work;
      if (work >= budget) return { status: 'stuck', work };
      if (b.status === 'solved' && a.status === 'contradiction') {
        grid.set(b.grid);
        return { status: 'solved', work };
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') {
        return { status: 'contradiction', work };
      }
      if (a.status === 'contradiction' || b.status === 'contradiction') {
        grid[cell] = a.status === 'contradiction' ? EMPTY : FILLED;
        const dr = new Uint8Array(H);
        const dc = new Uint8Array(W);
        dr[(cell / W) | 0] = 1;
        dc[cell % W] = 1;
        const pr = propagate(p, grid, budget - work, dr, dc);
        work += pr.work;
        if (pr.status !== 'stuck') return { status: pr.status, work };
        moved = true;
      } else {
        // Both trials ran clean: settle every cell they agree on.
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          const pr = propagate(p, grid, budget - work);
          work += pr.work;
          if (pr.status !== 'stuck') return { status: pr.status, work };
          moved = true;
        }
      }
    }
  }
  return { status: 'stuck', work };
}

// ---------------------------------------------------------------------------
// Depth-first search
// ---------------------------------------------------------------------------

// Branch on the first unknown cell of the line (row or column) with the
// fewest unknown cells: the most constrained line first. Row-major order
// breaks ties, so the choice is deterministic.
function branchCell(p, grid) {
  const { width: W, height: H } = p;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  return best;
}

// Search for one solution within `budget` line solves (shared by every node)
// and `maxNodes` search nodes. Returns the solved grid, or null.
export function search(p, budget, maxNodes) {
  const state = { work: 0, nodes: 0, out: false };
  const visit = (grid) => {
    if (state.out) return null;
    if (++state.nodes > maxNodes) { state.out = true; return null; }
    const g = grid.slice();
    const r = probe(p, g, budget - state.work);
    state.work += r.work;
    if (r.status === 'solved') return g;
    if (state.work >= budget) state.out = true;
    if (r.status === 'contradiction' || state.out) return null;
    const cell = branchCell(p, g);
    if (cell < 0) return null;
    for (const v of [FILLED, EMPTY]) {
      const h = g.slice();
      h[cell] = v;
      const found = visit(h);
      if (found) return found;
      if (state.out) return null;
    }
    return null;
  };
  return visit(new Int8Array(p.width * p.height));
}

// ---------------------------------------------------------------------------
// One puzzle, budgeted by work
// ---------------------------------------------------------------------------
//
// Small and medium puzzles get a generous search budget: probing plus search
// settles them. Large puzzles (60+ a side) are far beyond exact search in the
// wall budget — random planted grids leave line solving almost nothing to
// work with, and a probe pass settles about one cell — so they get only a
// cheap attempt and otherwise answer with the propagated partial grid. The
// caps are counts of line solves, fixed per puzzle size, so the total work
// (and therefore the runtime) is bounded no matter what set is drawn.

function solvePuzzle(p) {
  const cells = p.width * p.height;
  // Budget by longest side, not by cell count: the 40-50-a-side tier still
  // yields to probing (its root probe alone costs tens of thousands of line
  // solves), while the 60-70 tier does not, so it gets only a cheap attempt.
  const big = Math.max(p.width, p.height) > 50;
  const budget = big ? 12000 : 600000;
  const maxNodes = big ? 200 : 20000;
  const found = search(p, budget, maxNodes);
  if (found && checkGrid(p, found)) return found;
  // Fallback: the best partial grid propagation can reach; unknowns stay '.'.
  const grid = new Int8Array(cells);
  propagate(p, grid, 100000);
  return grid;
}

function gridText(p, grid) {
  const out = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Entry point: one run answers every instance in the input directory.
// ---------------------------------------------------------------------------

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  const grid = solvePuzzle(puzzle);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
}

