/*
 * math.js - every formula in Flickwise. No drawing, no mouse, no page: numbers in, numbers out.
 * Works in the browser (global SensMath) and in Node (for tests/).
 *
 * The unit used everywhere is DEGREES PER COUNT (dpc): how far the camera turns
 * for one tick of the mouse. Every game's sensitivity is just a multiple of it.
 */
(function (root) {
  'use strict';

  // What matters in each kind of game. In tactical shooters you hold your crosshair where
  // enemies appear, so most kills need only a small correction. But small corrections alone
  // favour a low sensitivity, because the hand hardly has to travel. Big flicks pull the
  // other way, so the two count equally. In Apex, Overwatch and Fortnite enemies come from
  // all sides and keep moving, so turning far and tracking count more.
  const TACTICAL = { small: 0.4, big: 0.4, track: 0.2 };
  const MOVEMENT = { small: 0.15, big: 0.4, track: 0.45 };
  // yaw: degrees turned per mouse count when the in-game sensitivity is 1.
  const GAMES = [
    { id: 'valorant', name: 'Valorant', yaw: 0.07, weights: TACTICAL },
    { id: 'cs2', name: 'CS2 / CS:GO', yaw: 0.022, weights: TACTICAL },
    { id: 'apex', name: 'Apex Legends', yaw: 0.022, weights: MOVEMENT },
    { id: 'ow2', name: 'Overwatch 2', yaw: 0.0066, weights: MOVEMENT },
    { id: 'fortnite', name: 'Fortnite (%)', yaw: 0.005555, weights: MOVEMENT },
  ];
  const SMALL = 8; // degrees: flicks shorter than this are small corrections

  const dpcToGame = (dpc, yaw) => dpc / yaw;
  // A full turn takes 360/dpc counts, the mouse sends `dpi` counts per inch, 2.54 cm per inch.
  const dpcToCm360 = (dpc, dpi) => (360 / dpc / dpi) * 2.54;
  const cm360ToDpc = (cm, dpi) => (360 * 2.54) / (cm * dpi);

  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const median = (a) => {
    const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  /*
   * FLICK GAIN: where did the first, instinctive movement end up?
   *
   * samples: [{t (ms), p (degrees moved towards the target)}], dist: degrees to the target.
   * A flick is one fast throw followed by small corrections made by eye. We find
   * the end of the throw and return p / dist: 1.10 means it went 10% too far.
   * Returns null when no clear throw is found.
   */
  function flickGain(samples, dist) {
    if (samples.length < 4) return null;
    // 1. Resample to an even 4 ms grid (mouse events do not arrive evenly).
    const STEP = 4, t0 = samples[0].t, t1 = samples[samples.length - 1].t;
    const pos = [];
    for (let t = t0, j = 0; t <= t1; t += STEP) {
      while (j < samples.length - 2 && samples[j + 1].t < t) j++;
      const a = samples[j], b = samples[j + 1];
      const f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1;
      pos.push(a.p + (b.p - a.p) * f);
    }
    // 2. Speed over a 24 ms window, which smooths out jitter.
    const W = 3, v = pos.map((_, i) => {
      const a = Math.max(0, i - W), b = Math.min(pos.length - 1, i + W);
      return b > a ? (pos[b] - pos[a]) / ((b - a) * STEP / 1000) : 0;
    });
    // 3. Walk forward. The throw ends when speed collapses from its peak,
    //    or when it dips and then climbs again (a correction has started).
    let peak = 0;
    for (let i = 0; i < v.length; i++) {
      if (v[i] > peak) { peak = v[i]; continue; }
      if (peak < 40 || pos[i] < dist * 0.3) continue;
      const stopped = v[i] < peak * 0.12;
      const rising = v[i] < peak * 0.5 && i + 4 < v.length && v[i + 4] > v[i] * 1.15;
      if (stopped || rising) {
        const gain = pos[i] / dist;
        return gain > 0.4 && gain < 2 ? gain : null;
      }
    }
    return null;
  }

  // When did the hand start moving? First sample 3% of the way there (at least 0.15 degrees).
  function moveStart(samples, dist) {
    const far = Math.max(0.15, dist * 0.03), s = samples.find((q) => q.p > far);
    return s ? s.t : null;
  }

  // Invert a square matrix by Gauss-Jordan elimination.
  function invert(M) {
    const n = M.length, a = M.map((r, i) => [...r, ...r.map((_, j) => (i === j ? 1 : 0))]);
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
      [a[c], a[p]] = [a[p], a[c]];
      const d = a[c][c];
      if (Math.abs(d) < 1e-12) return null;
      a[c] = a[c].map((v) => v / d);
      for (let r = 0; r < n; r++) if (r !== c) { const f = a[r][c]; a[r] = a[r].map((v, k) => v - f * a[c][k]); }
    }
    return a.map((r) => r.slice(n));
  }

  /*
   * Least-squares parabola y = a*x^2 + b*x + c. Each run gets its own c, because you may
   * play better overall on one day than another; the shape (a, b) is shared.
   * Also returns s2 (variance of the noise) and inv, which give the error in a and b.
   */
  function fitParabola(xs, ys, runs) {
    const ids = [...new Set(runs)];
    const X = xs.map((x, i) => [x * x, x, ...ids.map((id) => (runs[i] === id ? 1 : 0))]);
    const k = X[0].length;
    const XtX = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => X.reduce((s, r) => s + r[i] * r[j], 0)));
    const inv = invert(XtX);
    if (!inv) return null;
    const Xty = XtX.map((_, i) => X.reduce((s, r, n) => s + r[i] * ys[n], 0));
    const w = inv.map((r) => r.reduce((s, v, j) => s + v * Xty[j], 0));
    const df = Math.max(1, xs.length - k);
    const rss = X.reduce((s, r, i) => s + (ys[i] - r.reduce((t, v, j) => t + v * w[j], 0)) ** 2, 0);
    return { a: w[0], b: w[1], c: Object.fromEntries(ids.map((id, i) => [id, w[i + 2]])), c0: w[2], s2: rss / df, df, inv };
  }

  /*
   * One number per round, lower is better. Logs turn "10% worse tracking" and
   * "10% slower flicks" into the same size of penalty, so they can be added.
   *
   * Flicks: only the time spent moving counts. The wait before you move is your reaction
   * time, which sensitivity does not change. Far or tiny targets naturally take longer,
   * so each time is compared with the difficulty of that flick, log2(distance/size + 1)
   * (Fitts's law). Then flicks of different lengths can be compared fairly.
   */
  const MISS_PENALTY = 0.2; // seconds added per missed shot
  const flickCost = (f) => Math.log(Math.max(0.08, f.move) + MISS_PENALTY * f.misses)
    - Math.log(Math.log2(f.dist / f.size + 1));
  // Average with the best and worst value dropped, so one unlucky flick cannot spoil a round.
  function trimmedMean(a) {
    const s = [...a].sort((x, y) => x - y);
    return mean(s.length >= 5 ? s.slice(1, -1) : s);
  }
  // How much slower big flicks are at `dpc` than at the player's own fastest sensitivity
  // for them (0.1 = 10%). null if the rounds do not show it clearly.
  function bigFlickLoss(rounds, dpc) {
    const b = analyse(rounds, { small: 0, big: 1, track: 0 });
    return b.curved && !(b.openLow && b.openHigh) ? Math.max(0, Math.exp(b.curve(dpc) - b.curve(b.best)) - 1) : null;
  }
  const isSmall = (f) => f.dist < SMALL;
  const smallFlicks = (r) => r.flicks.filter(isSmall), bigFlicks = (r) => r.flicks.filter((f) => !isSmall(f));
  function roundCost(r, w = TACTICAL) {
    return w.small * trimmedMean(smallFlicks(r).map(flickCost))
      + w.big * trimmedMean(bigFlicks(r).map(flickCost))
      + w.track * Math.log(r.trackError);
  }

  /*
   * INSTINCT: fit ln(gain) = m*ln(sensitivity) + k and find where a throw lands
   * just short of the target. (0.95, not 1: people naturally aim a touch short,
   * because correcting forwards is easier than coming back.)
   * If m is near zero the player adapted to every sensitivity, so there is no answer.
   */
  const NATURAL_GAIN = 0.95;
  function instinct(rounds) {
    const pts = [];
    for (const r of rounds) {
      const g = bigFlicks(r).map((f) => f.gain) // small ones are too short to have a clear throw
        .filter((x) => x !== null);
      if (g.length >= 3) pts.push([Math.log(r.dpc), Math.log(median(g))]);
    }
    if (pts.length < 4) return null;
    const mx = mean(pts.map((p) => p[0])), my = mean(pts.map((p) => p[1]));
    const sxx = pts.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
    const sxy = pts.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0);
    const slope = sxy / sxx;
    if (!(slope >= 0.15)) return null;
    const x = mx + (Math.log(NATURAL_GAIN) - my) / slope;
    const xs = pts.map((p) => p[0]);
    if (x < Math.min(...xs) || x > Math.max(...xs)) return null;
    return { dpc: Math.exp(x), slope };
  }

  /*
   * PERFORMANCE: fit a parabola to cost against ln(sensitivity). Its lowest point
   * is the recommendation.
   *
   * RANGE: at the true best, the curve is flat (slope 2ax + b = 0). Noise means we only
   * know that slope roughly, so the range is every x where the slope could still be zero:
   *     |2ax + b| <= t * (standard error of 2ax + b)
   * t is chosen for 80%: with noise like ours, the true best is inside about 8 times in 10.
   * More rounds shrink the standard error, so the range narrows. (This is Fieller's method.)
   */
  const NOISE_FLOOR = 0.03 ** 2; // never believe rounds are more repeatable than 3%
  function analyse(rounds, weights = TACTICAL) {
    const runs = rounds.map((r) => r.run || 0);
    const lx = rounds.map((r) => Math.log(r.dpc)), raw = rounds.map((r) => roundCost(r, weights));
    const x0 = mean(lx), xs = lx.map((x) => x - x0);
    const lo = Math.min(...xs), hi = Math.max(...xs);
    const f = fitParabola(xs, raw, runs);
    // Put every run on the first run's level so the dots can share one chart.
    const cost = raw.map((c, i) => (f ? c - f.c[runs[i]] + f.c0 : c));
    let best = xs[cost.indexOf(Math.min(...cost))], low = lo, high = hi;
    let quality = 'low', atEdge = false;
    const curved = !!f && f.a > 0.02;
    if (curved) {
      const vertex = -f.b / (2 * f.a);
      atEdge = vertex <= lo || vertex >= hi;
      best = Math.min(hi, Math.max(lo, vertex));
      const t = 1.2816 * (1 + 0.75 / f.df), s2 = Math.max(NOISE_FLOOR, f.s2);
      const couldBeFlat = (x) => {
        const variance = s2 * (4 * x * x * f.inv[0][0] + 4 * x * f.inv[0][1] + f.inv[1][1]);
        return (2 * f.a * x + f.b) ** 2 <= t * t * variance;
      };
      const step = 0.002;
      for (low = best; low > lo && couldBeFlat(low - step);) low -= step;
      for (high = best; high < hi && couldBeFlat(high + step);) high += step;
      low = Math.max(lo, low); high = Math.min(hi, high);
      const width = Math.exp(high - low), open = low <= lo || high >= hi;
      quality = atEdge || open ? 'low' : width < 1.35 ? 'high' : width < 1.8 ? 'medium' : 'low';
    }
    return {
      best: Math.exp(best + x0), low: Math.exp(low + x0), high: Math.exp(high + x0),
      quality, atEdge, curved,
      noise: f ? Math.sqrt(Math.max(NOISE_FLOOR, f.s2)) : 0.1, // how much one round's cost varies by luck
      // True when the range is only the limits of what was tested, not a real finding.
      openLow: low <= lo + 1e-9, openHigh: high >= hi - 1e-9,
      instinct: instinct(rounds),
      cost,
      curve: curved ? (dpc) => { const x = Math.log(dpc) - x0; return f.a * x * x + f.b * x + f.c0; } : null,
    };
  }

  /*
   * BLIND TEST: is sensitivity A better than B? Both were played the same number of times
   * without the player knowing which was which. gap > 0 means A was better (0.1 = 10%).
   * sure is false when luck alone could easily explain a gap this size.
   */
  function compare(roundsA, roundsB, weights, noise) {
    const gap = mean(roundsB.map((r) => roundCost(r, weights))) - mean(roundsA.map((r) => roundCost(r, weights)));
    const luck = noise * Math.sqrt(1 / roundsA.length + 1 / roundsB.length);
    return { gap: Math.exp(Math.abs(gap)) - 1, aBetter: gap > 0, sure: Math.abs(gap) > 1.65 * luck };
  }

  // First pass: five sensitivities spread evenly (in ratio) around the comfortable
  // one the player picked, from 0.6x to 1.67x.
  const COARSE = [0.6, 0.77, 1, 1.29, 1.67];
  // If earlier runs found no clear best, spread out more: bigger differences in sensitivity
  // make bigger differences in score, which are easier to see through the noise.
  const WIDE = [0.45, 0.67, 1, 1.49, 2.2];
  const coarsePass = (comfortable, wide) => (wide ? WIDE : COARSE).map((k) => comfortable * k);
  // Second pass: four sensitivities on both sides of where the first pass points. Not too
  // close: neighbours score almost the same, so they say little about where the bottom is.
  function finePass(rounds, weights) {
    const r = analyse(rounds, weights);
    const c = r.instinct ? Math.sqrt(r.best * r.instinct.dpc) : r.best;
    return [0.72, 0.88, 1.14, 1.39].map((k) => c * k);
  }

  // If the best is at the edge of what was tested, the real best may lie beyond it:
  // return two more sensitivities further out. Otherwise return nothing.
  function extraPass(rounds, weights) {
    const s = rounds.map((r) => r.dpc), lo = Math.min(...s), hi = Math.max(...s);
    const { best } = analyse(rounds, weights);
    if (best >= hi * 0.999) return [hi * 1.25, hi * 1.55];
    if (best <= lo * 1.001) return [lo / 1.25, lo / 1.55];
    return [];
  }

  // Small seeded random generator, so every round gets the same difficulty.
  function rng(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(a, rand = Math.random) {
    const s = [...a];
    for (let i = s.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [s[i], s[j]] = [s[j], s[i]];
    }
    return s;
  }

  const api = { GAMES, dpcToGame, dpcToCm360, cm360ToDpc, mean, median, flickGain, moveStart, trimmedMean, smallFlicks, bigFlicks, bigFlickLoss, fitParabola,
    roundCost, instinct, analyse, compare, coarsePass, finePass, extraPass, rng, shuffle };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SensMath = api;
})(typeof window !== 'undefined' ? window : globalThis);
