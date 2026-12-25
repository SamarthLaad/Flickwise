// Run with: node tests/test.js
// Uses made-up players whose best sensitivity we already know, and checks that we find it.
const assert = require('node:assert');
const M = require('../js/math.js');

// 1. Conversions
assert.ok(Math.abs(M.dpcToCm360(0.35 * 0.07, 800) - 46.65) < 0.05);
assert.ok(Math.abs(M.dpcToGame(0.35 * 0.07, 0.022) - 1.1136) < 0.001); // Valorant 0.35 -> CS2 1.114
assert.ok(Math.abs(M.dpcToCm360(M.cm360ToDpc(40, 1600), 1600) - 40) < 1e-9);

// 2. Flick detection: a smooth throw to gain*dist, then a correction onto the target
const rand = M.rng(1);
const normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
const smooth = (u) => { u = Math.min(1, Math.max(0, u)); return 10 * u ** 3 - 15 * u ** 4 + 6 * u ** 5; };
let worst = 0;
for (const gain of [0.8, 0.9, 1, 1.1, 1.25]) for (const dist of [8, 16, 32]) for (const gap of [0, 60]) {
  const s = [{ t: 0, p: 0 }];
  for (let t = 1; t < 700; t += 1 + rand() * 7) {
    const p = gain * dist * smooth((t - 180) / 180) + (1 - gain) * dist * smooth((t - 360 - gap) / 140);
    s.push({ t, p });
  }
  const g = M.flickGain(s, dist);
  assert.ok(g !== null, `no flick found: gain ${gain}, dist ${dist}`);
  worst = Math.max(worst, Math.abs(g / gain - 1));
}
assert.ok(worst < 0.06, `flick gain off by ${worst}`);

// 3. Whole test, on made-up players. noise 1 = steady player, 2 = erratic player.
const DISTS = [2, 2.5, 3, 3.5, 4, 5, 6, 12, 18, 26, 36, 45];
function play(dpc, best, run, noise) {
  const x = Math.log(dpc / best), day = 0.05 * Math.sin(run * 9);
  return { dpc, run, onTarget: 0.5, trackError: 1.5 * Math.exp(0.5 * x * x + day + 0.08 * noise * normal()),
    flicks: DISTS.map((dist) => {
      const size = dist < 8 ? 0.55 : 1.1;
      const move = 0.13 * Math.log2(dist / size + 1) * Math.exp(0.6 * x * x + day + 0.18 * noise * normal()) + (rand() < 0.04 ? 0.6 : 0);
      return { dist, size, move, time: move + 0.24, misses: 0, gain: dist < 8 ? null : 0.95 * Math.exp(0.5 * x + 0.1 * normal()) };
    }) };
}
const N = 600, report = [];
for (const noise of [1, 2]) for (const nRuns of [1, 2, 3]) {
  const errs = [], widths = [];
  let inside = 0;
  for (let i = 0; i < N; i++) {
    const best = M.cm360ToDpc(28 + rand() * 32, 800), rounds = [];
    for (let run = 1; run <= nRuns; run++) {
      const comfortable = best * Math.exp(0.3 * normal()); // their pick is usually off by about 30%
      for (const d of M.coarsePass(comfortable)) rounds.push(play(d, best, run, noise));
      for (const d of M.finePass(rounds)) rounds.push(play(d, best, run, noise));
      for (let k = 0; k < 2; k++) for (const d of M.extraPass(rounds)) rounds.push(play(d, best, run, noise));
    }
    const r = M.analyse(rounds);
    errs.push(Math.abs(Math.log(r.best / best)));
    widths.push(Math.log(r.high / r.low) / 2);
    if (best >= r.low && best <= r.high) inside++;
  }
  const pc = (x) => `${((Math.exp(x) - 1) * 100).toFixed(0)}%`;
  report.push({ player: noise === 1 ? 'steady' : 'erratic', runs: nRuns, 'typical error': pc(M.median(errs)),
    'range': `+-${pc(M.median(widths))}`, 'true best inside': `${(inside / N * 100).toFixed(0)}%` });
  assert.ok(inside / N > 0.7, 'range is too narrow to be honest');
}

// 4. Bad data must not crash it
const flat = M.coarsePass(0.02).map((dpc) => ({ dpc, trackError: 2, onTarget: 0,
  flicks: DISTS.map((dist) => ({ dist, size: 1, misses: 0, time: 3, move: 3, gain: null })) }));
assert.equal(M.analyse(flat).quality, 'low');
assert.equal(M.analyse(flat).instinct, null);

// 5. A player with no preference must not be given limits that look like a result
const same = M.coarsePass(0.03).map((d, i) => play(d, d, 1, i % 2 ? 1 : 1.5));
const s = M.analyse(same);
assert.ok(s.high <= Math.max(...same.map((r) => r.dpc)) * 1.0001);
assert.ok(s.curved || (s.openLow && s.openHigh));

// 6. If small corrections and big flicks prefer different sensitivities, a tactical shooter
//    should land nearer the small one than a tracking game does
{
  const split = M.coarsePass(0.03).map((dpc) => {
    const a = play(dpc, 0.026, 1, 0.1), b = play(dpc, 0.036, 1, 0.1);
    return { ...b, flicks: [...M.smallFlicks(a), ...M.bigFlicks(b)] };
  });
  const [val, , , ow] = M.GAMES.map((g) => M.analyse(split, g.weights).best);
  assert.ok(val < ow, `Valorant ${val} should be below Overwatch ${ow}`);
}

// 7. The blind test should rarely name a winner between equals, and usually find a clear one
{
  const trial = (a, b, n) => {
    let named = 0, right = 0;
    for (let i = 0; i < 1000; i++) {
      const A = Array.from({ length: n }, () => play(a, 0.03, 1, 1)), B = Array.from({ length: n }, () => play(b, 0.03, 1, 1));
      const c = M.compare(A, B, M.GAMES[0].weights, NOISE);
      if (c.sure) { named++; if (c.aBetter) right++; }
    }
    return { named: named / 1000, right: right / 1000 };
  };
  const many = Array.from({ length: 2000 }, () => M.roundCost(play(0.03, 0.03, 1, 1))), avg = M.mean(many);
  const NOISE = Math.sqrt(M.mean(many.map((x) => (x - avg) ** 2)));
  const equal = trial(0.03, 0.03, 2), clear = trial(0.03, 0.05, 2);
  assert.ok(equal.named < 0.15, `named a winner between equals ${equal.named}`);
  assert.ok(clear.right > 0.8, `missed a clear winner ${clear.right}`);
  console.log(`Blind test: false winner ${(equal.named * 100).toFixed(0)}%, clear winner found ${(clear.right * 100).toFixed(0)}%`);
}

console.log('All tests passed');
console.log(`Flick detection: worst error ${(worst * 100).toFixed(1)}%`);
console.table(report);
