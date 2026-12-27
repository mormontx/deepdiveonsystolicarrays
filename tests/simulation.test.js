'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'simulation.js'), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox, { filename: 'simulation.js' });
const Sim = sandbox.window.SystolicSim;

const NS = [2, 3, 4];

// Deterministic pseudo-random matrices keep the suite reproducible while
// still checking a varied set of positive, negative and zero entries.
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomMatrix(n, rng) {
  return Array.from({ length: n }, () =>
    Array.from({ length: n }, () => Math.floor(rng() * 19) - 9)
  );
}

function modeCases() {
  return [
    {
      label: 'conventional scalar',
      make: (A, B) => Sim.simulateConventional(A, B, 'scalar'),
      cycles: (n) => n * n * n,
      reads: (n) => 2 * n * n * n,
      writes: (n) => n * n,
      macs: (n) => n * n * n,
      hops: () => 0
    },
    {
      label: 'conventional SIMD',
      make: (A, B) => Sim.simulateConventional(A, B, 'simd'),
      cycles: (n) => n * n,
      reads: (n) => 2 * n * n * n,
      writes: (n) => n * n,
      macs: (n) => n * n * n,
      hops: () => 0
    },
    {
      label: 'systolic output-stationary',
      make: (A, B) => Sim.simulateSystolic(A, B, 'output-stationary'),
      cycles: (n) => 3 * n - 2,
      reads: (n) => 2 * n * n,
      writes: (n) => n * n,
      macs: (n) => n * n * n,
      hops: (n) => 2 * n * n * (n - 1)
    },
    {
      label: 'systolic weight-stationary',
      make: (A, B) => Sim.simulateSystolic(A, B, 'weight-stationary'),
      cycles: (n) => 3 * n - 2,
      reads: (n) => 2 * n * n,
      writes: (n) => n * n,
      macs: (n) => n * n * n,
      hops: (n) => 2 * n * n * (n - 1)
    }
  ];
}

for (const n of NS) {
  test(`all four modes compute the exact A×B product for n=${n} (preset + random matrices)`, () => {
    const rng = seededRandom(1000 + n);
    const pairs = [
      Sim.PRESETS[n],
      ...Array.from({ length: 4 }, () => ({ A: randomMatrix(n, rng), B: randomMatrix(n, rng) }))
    ];

    for (const { A, B } of pairs) {
      const expected = Sim.exactMatMul(A, B);
      for (const mode of modeCases()) {
        const sim = mode.make(A, B);
        const final = sim.finalSnapshot;
        assert.deepEqual(
          final.C,
          expected,
          `${mode.label} produced the wrong product for n=${n}`
        );
        assert.equal(final.done, true, `${mode.label} should be marked done at its final tick`);
        assert.equal(final.justFinished, true, `${mode.label} should mark its final tick as just finished`);
        assert.equal(final.t, sim.totalCycles - 1);
      }
      assert.equal(Sim.verifySimulation(A, B).ok, true);
    }
  });
}

for (const n of NS) {
  test(`closed-form final counters, cycles and local hops for n=${n}`, () => {
    for (const mode of modeCases()) {
      const sim = mode.make(Sim.PRESETS[n].A, Sim.PRESETS[n].B);
      const final = sim.finalSnapshot;

      assert.equal(sim.totalCycles, mode.cycles(n), `${mode.label} totalCycles`);
      assert.equal(final.sramReads, mode.reads(n), `${mode.label} reads`);
      assert.equal(final.sramWrites, mode.writes(n), `${mode.label} writes`);
      assert.equal(final.macOps, mode.macs(n), `${mode.label} MACs`);
      assert.equal(final.localHops, mode.hops(n), `${mode.label} neighbor hops`);
      assert.equal(sim.snapshots.length, sim.totalCycles + 1, `${mode.label} snapshot count`);

      // The t=-1 snapshot exists and no work has completed there.
      const initial = sim.snapshots[0];
      assert.equal(initial.t, -1);
      assert.equal(initial.done, false);
      assert.equal(initial.macOps, 0);
    }

    const os = Sim.simulateSystolic(Sim.PRESETS[n].A, Sim.PRESETS[n].B, 'output-stationary');
    const ws = Sim.simulateSystolic(Sim.PRESETS[n].A, Sim.PRESETS[n].B, 'weight-stationary');

    // Both systolic flows count only edge reads, and WS counts preload B
    // up-front (visible at t=-1) before any MAC runs.
    assert.equal(os.finalSnapshot.sramReads, 2 * n * n);
    assert.equal(ws.finalSnapshot.sramReads, 2 * n * n);
    assert.equal(os.snapshots[0].sramReads, 0);
    assert.equal(os.snapshots[0].preloadActive, false);
    assert.equal(ws.snapshots[0].sramReads, n * n);
    assert.equal(ws.snapshots[0].preloadActive, true);
    assert.equal(ws.snapshots[0].justFinished, false);
  });
}

test('quiescentSnapshot clears only transient activity and never mutates its input', () => {
  const { A, B } = Sim.PRESETS[3];
  const scalar = Sim.simulateConventional(A, B, 'scalar');
  const simd = Sim.simulateConventional(A, B, 'simd');
  const os = Sim.simulateSystolic(A, B, 'output-stationary');
  const ws = Sim.simulateSystolic(A, B, 'weight-stationary');

  const cases = [
    { label: 'conventional scalar t=0', snap: scalar.snapshots[1] },
    { label: 'conventional SIMD t=0', snap: simd.snapshots[1] },
    { label: 'output-stationary mid-run', snap: os.snapshots[3] },
    { label: 'output-stationary final tick', snap: os.snapshots[os.snapshots.length - 1] },
    { label: 'weight-stationary mid-run', snap: ws.snapshots[3] },
    { label: 'weight-stationary final tick', snap: ws.snapshots[ws.snapshots.length - 1] }
  ];

  const emptyArrayFields = [
    'activeOps', 'busPackets', 'activeReadsA', 'activeReadsB', 'activeWritesC',
    'leftFetches', 'topFetches', 'rightHops', 'downHops', 'bottomDrains'
  ];
  const zeroFields = ['busLoad', 'cycleReads', 'cycleWrites', 'cycleMacs', 'cycleHops'];
  const falseFields = ['preloadActive', 'justFinished'];
  const cumulativeFields = [
    'done', 'n', 'totalCycles', 'sramReads', 'sramWrites', 'macOps', 'localHops',
    'preloadReads', 'C', 'cDone', 'aReads', 'bReads', 'peHistory'
  ];

  for (const { label, snap } of cases) {
    const before = JSON.stringify(snap);
    const quiet = Sim.quiescentSnapshot(snap);

    assert.notEqual(quiet, snap, `${label}: must return a derived object`);
    assert.equal(JSON.stringify(snap), before, `${label}: input snapshot must not be mutated`);

    for (const field of emptyArrayFields) {
      assert.ok(Array.isArray(quiet[field]), `${label}: ${field} should be an array`);
      assert.equal(quiet[field].length, 0, `${label}: ${field} should be empty`);
    }
    for (const field of zeroFields) {
      assert.equal(quiet[field], 0, `${label}: ${field} should be zero`);
    }
    for (const field of falseFields) {
      assert.equal(quiet[field], false, `${label}: ${field} should be false`);
    }
    assert.equal(quiet.activePEs.length, snap.n, `${label}: activePEs row count`);
    assert.ok(quiet.activePEs.every((row) => row.length === snap.n && row.every((v) => v === false)),
      `${label}: all activePEs flags should be false`);

    for (const field of cumulativeFields) {
      if (field in snap) {
        assert.deepEqual(quiet[field], snap[field], `${label}: ${field} must be preserved`);
      }
    }
    if ('leftQueues' in snap) {
      assert.deepEqual(quiet.leftQueues, snap.leftQueues, `${label}: leftQueues must be preserved`);
      assert.deepEqual(quiet.topQueues, snap.topQueues, `${label}: topQueues must be preserved`);
    }

    if (snap.peState) {
      assert.notEqual(quiet.peState, snap.peState, `${label}: peState grid must be copied`);
      for (let r = 0; r < snap.n; r++) {
        assert.notEqual(quiet.peState[r], snap.peState[r], `${label}: peState row must be copied`);
        for (let c = 0; c < snap.n; c++) {
          const original = snap.peState[r][c];
          const cell = quiet.peState[r][c];
          assert.notEqual(cell, original, `${label}: PE(${r},${c}) cell must be copied`);
          assert.equal(cell.active, false, `${label}: PE(${r},${c}) should be inactive`);
          for (const field of ['aIn', 'aRef', 'bIn', 'bRef', 'pIn', 'pOut', 'prod']) {
            assert.equal(cell[field], null, `${label}: PE(${r},${c}).${field} should be cleared`);
          }
          for (const field of ['r', 'c', 'done', 'acc', 'weight']) {
            assert.equal(cell[field], original[field], `${label}: PE(${r},${c}).${field} should be retained`);
          }
        }
      }
    } else {
      assert.equal(quiet.peState, undefined, `${label}: no peState should be invented`);
    }
  }

  // Sanity check that this test exercised live, highlighted steps.
  assert.ok(os.snapshots[3].activePEs.some((row) => row.some(Boolean)));
  assert.ok(ws.snapshots[3].activePEs.some((row) => row.some(Boolean)));
  assert.ok(os.snapshots[os.snapshots.length - 1].justFinished);
  assert.ok(os.snapshots[3].peState.some((row) => row.some((cell) => cell.active)));
});

test('3×3 scalar/OS narrative: final live tick, quiescent tail, full-run result', () => {
  const { A, B } = Sim.PRESETS[3];
  const conv = Sim.simulateConventional(A, B, 'scalar');
  const sys = Sim.simulateSystolic(A, B, 'output-stationary');
  const config = { n: 3, convMode: 'scalar', sysMode: 'output-stationary' };
  const at = (sim, t) => sim.snapshots[Math.max(0, Math.min(t + 1, sim.snapshots.length - 1))];

  const finishTick = 6;
  assert.equal(sys.totalCycles - 1, finishTick);
  const atFinish = Sim.getCycleNarrative(at(conv, finishTick), at(sys, finishTick), finishTick, config);
  assert.match(atFinish, /Output-Stationary Systolic performs 1 MAC/);
  assert.match(atFinish, /1 C cell completes and writes back\./);
  assert.doesNotMatch(atFinish, /drain/i, 'output-stationary cells must not be called drains');
  assert.doesNotMatch(atFinish, /Full run:/, 'the full-run comparison is not due at t=6');

  for (let t = 7; t <= 26; t++) {
    const text = Sim.getCycleNarrative(at(conv, t), at(sys, t), t, config);
    assert.match(text, /Output-Stationary Systolic already finished at t=6/, `t=${t}`);
    assert.doesNotMatch(text, /performs|forwards|drain/i, `t=${t} must not replay systolic work`);
    assert.match(text, /all 27 MACs are done with 18 total reads/, `t=${t} total reads for all MACs`);
    if (t < 26) {
      assert.doesNotMatch(text, /× fewer/, `t=${t} must not claim a read lead before the conventional run is done`);
    }
  }

  const finalText = Sim.getCycleNarrative(at(conv, 26), at(sys, 26), 26, config);
  assert.match(finalText, /Full run: 54 vs 18 reads → 3\.0× fewer memory reads for the systolic array\./);
});

test('weight-stationary uses drain wording only for its own bottom-row writebacks', () => {
  const { A, B } = Sim.PRESETS[3];
  const conv = Sim.simulateConventional(A, B, 'scalar');
  const os = Sim.simulateSystolic(A, B, 'output-stationary');
  const ws = Sim.simulateSystolic(A, B, 'weight-stationary');
  const osConfig = { n: 3, convMode: 'scalar', sysMode: 'output-stationary' };
  const wsConfig = { n: 3, convMode: 'scalar', sysMode: 'weight-stationary' };
  const at = (sim, t) => sim.snapshots[Math.max(0, Math.min(t + 1, sim.snapshots.length - 1))];

  let sawWsDrain = false;
  for (let t = 0; t <= 26; t++) {
    const osText = Sim.getCycleNarrative(at(conv, t), at(os, t), t, osConfig);
    assert.doesNotMatch(osText, /drain/i, `OS narrative at t=${t} must never say drain`);

    const wsText = Sim.getCycleNarrative(at(conv, t), at(ws, t), t, wsConfig);
    if (t <= ws.totalCycles - 1) {
      if (at(ws, t).cycleWrites > 0) {
        assert.match(wsText, /C cells? drains? out\./, `WS writeback at t=${t} should say drain(s) out`);
        sawWsDrain = true;
      }
    } else {
      assert.doesNotMatch(wsText, /performs|forwards|drain/i, `WS quiescent tail at t=${t}`);
      assert.match(wsText, /Weight-Stationary Systolic already finished at t=6/);
    }
  }
  assert.ok(sawWsDrain, 'expected at least one WS bottom-row drain during its run');
});

test('2×2 SIMD and OS systolic both finish at t=3 and compare the full run', () => {
  const { A, B } = Sim.PRESETS[2];
  const conv = Sim.simulateConventional(A, B, 'simd');
  const sys = Sim.simulateSystolic(A, B, 'output-stationary');
  const config = { n: 2, convMode: 'simd', sysMode: 'output-stationary' };

  assert.equal(conv.totalCycles, 4);
  assert.equal(sys.totalCycles, 4);
  assert.equal(conv.finalSnapshot.t, 3);
  assert.equal(sys.finalSnapshot.t, 3);
  assert.equal(conv.finalSnapshot.done, true);
  assert.equal(sys.finalSnapshot.done, true);

  const atFinish = Sim.getCycleNarrative(conv.finalSnapshot, sys.finalSnapshot, 3, config);
  assert.match(atFinish, /Conventional SIMD \(2 ALUs\) pulls 4 reads \+ 2 writes/);
  assert.match(atFinish, /Full run: 16 vs 8 reads → 2\.0× fewer memory reads for the systolic array\./);

  const after = Sim.getCycleNarrative(conv.finalSnapshot, sys.finalSnapshot, 4, config);
  assert.match(after, /Conventional SIMD \(2 ALUs\) already finished at t=3/);
  assert.match(after, /Output-Stationary Systolic already finished at t=3/);
  assert.doesNotMatch(after, /performs|forwards|drain/i);
  assert.match(after, /Full run: 16 vs 8 reads → 2\.0× fewer memory reads for the systolic array\./);
});
