/* app.js - the page: setup, the order of rounds, pausing, and the results screen. */
(function () {
  'use strict';
  const M = window.SensMath, I = window.SensInput, G = window.SensGame;
  const $ = (id) => document.getElementById(id);
  const show = (id) => {
    for (const s of ['setup', 'play', 'results']) $(s).hidden = s !== id;
    $('theme').hidden = id === 'play';
    if (id !== 'play') window.scrollTo(0, 0);
  };
  const fmt = (v) => v.toFixed(v < 10 ? 2 : 1);
  const store = {
    // The second name is what this project was called at first, so early runs are not lost.
    get: (k) => { try { return localStorage.getItem(k) ?? localStorage.getItem(k.replace('flickwise', 'sensfit')); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  let raw = null;          // null = not checked yet
  /*
   * Finished rounds from every run are kept in this browser and analysed together.
   * Runs are only combined if the DPI is the same.
   */
  let history = [];
  try { history = JSON.parse(store.get('flickwise-history')) || []; } catch { /* start empty */ }
  const FORMAT = 3; // goes up when the rounds change; older rounds cannot be compared, so leave them out
  history = history.filter((r) => r.format === FORMAT);
  const usable = (d) => history.filter((r) => r.dpi === d);
  let playing = false;
  let runId = 0;
  let quitTo = 'setup';    // where Quit goes: a blind test starts from the results page
  let shown = null;        // what the results page is showing: { rounds, d, r, w }

  /* ---------- dark and light ---------- */
  const root = document.documentElement;
  const nameTheme = () => { $('theme').textContent = root.dataset.theme === 'dark' ? 'Light mode' : 'Dark mode'; $('preview').src = window.SensRoom.preview(1520, 560); };
  $('theme').addEventListener('click', () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    store.set('flickwise-theme', root.dataset.theme); nameTheme();
  });
  nameTheme();

  /* ---------- setup ---------- */
  $('dpi').value = store.get('flickwise-dpi') || 800;
  function dpi() {
    const v = Number($('dpi').value);
    const ok = v >= 100 && v <= 32000;
    $('dpi-error').hidden = ok;
    if (ok) store.set('flickwise-dpi', v); else $('dpi').focus();
    return ok ? v : null;
  }

  function showRaw() {
    const box = $('raw-status');
    box.className = raw ? 'status good' : 'status warn';
    box.innerHTML = raw
      ? '<strong>✓ Raw input is on.</strong> Mouse acceleration cannot affect your result.'
      : `<strong>! This browser won't give raw input.</strong> Your result could be wrong if mouse acceleration is on.
         The easiest fix is to open this page in an up-to-date Chrome or Edge on a computer. Otherwise turn acceleration off yourself:
         <ul><li><b>Windows:</b> Settings → Bluetooth &amp; devices → Mouse → Additional mouse settings → Pointer Options → untick “Enhance pointer precision”.</li>
         <li><b>Mac:</b> System Settings → Mouse → Advanced → turn off “Pointer acceleration”.</li></ul>`;
  }
  function showLockError() {
    $('raw-status').className = 'status warn';
    $('raw-status').innerHTML = '<strong>! The browser did not lock the cursor.</strong> Wait two seconds and click again. If it keeps failing, open the page in its own tab.';
  }

  $('check').addEventListener('click', async () => {
    try { raw = await I.lock(G.canvas); I.unlock(); showRaw(); } catch { showLockError(); }
  });

  if (!I.canLock || !matchMedia('(any-pointer: fine)').matches) {
    $('raw-status').className = 'status warn';
    $('raw-status').innerHTML = '<strong>! You need a mouse.</strong> Flickwise works on a computer with a mouse, not on a phone or tablet.';
    $('start').disabled = $('check').disabled = true;
  }

  // The game whose numbers are shown big. All games are in the table either way.
  $('game').innerHTML = M.GAMES.map((g) => `<option value="${g.id}">${g.name}</option>`).join('');
  $('game').value = store.get('flickwise-game') || 'valorant';
  if (!$('game').value) $('game').value = 'valorant';
  $('game').addEventListener('change', () => store.set('flickwise-game', $('game').value));
  const game = () => M.GAMES.find((g) => g.id === $('game').value);

  $('sound').checked = G.sound.on = store.get('flickwise-sound') !== 'off';
  $('sound').addEventListener('change', () => { G.sound.on = $('sound').checked; store.set('flickwise-sound', G.sound.on ? 'on' : 'off'); });

  // Simple graphics: for slow computers, or if the room looks wrong.
  $('graphics').value = window.SensRoom.mode;
  $('graphics').addEventListener('change', () => { store.set('flickwise-graphics', $('graphics').value); location.reload(); });
  if (window.SensRoom.failed) $('graphics-note').textContent = 'The detailed room does not display correctly on this computer, so the simple one is on.';

  /* ---------- the test ---------- */
  const PHASE_TEXT = {
    tune: ['Set a comfortable speed', 'Scroll up for faster, down for slower (or use the ↑ ↓ keys). Shoot a few targets, then press Enter.'],
    settle: ['New sensitivity', 'Look around to get a feel for it.'],
    flick: ['Flick', 'Snap to each target and click. Some are near, some are far.'],
    track: ['Track', 'Keep the crosshair on the target. No clicking.'],
  };
  function hudText(round, title, text) {
    $('hud-round').textContent = round; $('hud-title').textContent = title; $('hud-text').textContent = text;
  }
  function setHud(n, total, phase, blind) {
    hudText(n === 0 ? 'Before we start' : `${blind ? 'Blind test, round' : 'Round'} ${n} of ${total}`, ...PHASE_TEXT[phase]);
    $('hud').dataset.phase = phase;   // the box shrinks out of the way once you are playing
    $('hud').classList.remove('fresh'); void $('hud').offsetWidth; $('hud').classList.add('fresh');
    $('bar').style.width = `${100 * Math.max(0, n - 1 + { tune: 0, settle: 0, flick: 0.12, track: 0.55 }[phase]) / total}%`;
  }

  function pause(message) {
    $('pause-text').textContent = message;
    $('pause').hidden = false;
    return new Promise((resolve) => {
      $('resume').onclick = async () => {
        try { raw = await I.lock(G.canvas); $('pause').hidden = true; resolve(); }
        catch { $('pause-text').textContent = 'The browser needs a moment after Esc. Click again.'; }
      };
    });
  }
  document.addEventListener('pointerlockchange', () => { if (playing && !document.pointerLockElement) G.stop(); });

  async function runTest(d) {
    const me = ++runId;
    const past = usable(d), run = Date.now(), w = game().weights, plan = [], rounds = [];
    const all = () => [...past, ...rounds];
    let total = 9, comfortable = null, start = G.tune.last || M.cm360ToDpc(35, d), extras = 0;
    playing = true; quitTo = 'setup';
    show('play'); $('pause').hidden = true;
    for (;;) {
      if (rounds.length === plan.length && comfortable) {      // time to plan the next pass
        let next = [];
        if (rounds.length === 0) {
          const before = past.length ? M.analyse(past, w) : null;
          next = M.coarsePass(comfortable, !!before && (before.openLow || before.openHigh));
        }
        else if (rounds.length === 5) next = M.finePass(all(), w);
        else if (extras < 2) { next = M.extraPass(all(), w); extras++; }
        if (!next.length) break;
        plan.push(...M.shuffle(next));
        total = Math.max(9, plan.length);
      }
      try {
        if (!comfortable) {
          setHud(0, total, 'tune');
          comfortable = await G.tune(start);
        } else {
          const n = rounds.length + 1;
          const result = await G.playRound(plan[n - 1], (p) => setHud(n, total, p));
          rounds.push({ ...result, run, dpi: d, format: FORMAT });
        }
      } catch (e) {
        if (e.message !== 'stopped') throw e;
        start = G.tune.last || start;
        await pause(comfortable ? 'Paused. This round will start again.' : 'Paused.');
        if (me !== runId) return;
      }
    }
    playing = false;
    I.unlock();
    history = [...history, ...rounds];
    store.set('flickwise-history', JSON.stringify(history));
    renderResults(all(), d);
    show('results');
  }

  $('start').addEventListener('click', async () => {
    const d = dpi();
    if (!d) return;
    const known = raw;
    try { raw = await I.lock(G.canvas); } catch { showLockError(); return; }
    showRaw();
    if (!raw && known !== false) { // first time we find out: let them read the warning
      I.unlock();
      $('start').textContent = 'Start anyway';
      $('raw-status').scrollIntoView({ block: 'center' });
      return;
    }
    runTest(d);
  });
  $('quit').addEventListener('click', () => { runId++; playing = false; show(quitTo); });
  $('again').addEventListener('click', () => show('setup'));
  $('fresh').addEventListener('click', () => {
    history = []; store.set('flickwise-history', '[]'); G.tune.last = null;
    showSaved(); show('setup');
  });
  $('see').addEventListener('click', () => {
    const d = dpi();
    if (!d) return;
    const rounds = usable(d);
    if (!rounds.length) { $('saved').textContent = `Your saved runs used a different DPI from ${d}.`; return; }
    renderResults(rounds, d); show('results');
  });
  function showSaved() {
    const n = new Set(history.map((r) => r.run)).size;
    $('saved').hidden = $('see').hidden = !n;
    $('saved').textContent = `${n} earlier run${n === 1 ? '' : 's'} saved. Runs at the same DPI are combined with this one.`;
  }
  showSaved();

  /* ---------- trying the result out ---------- */
  let blindRounds = [[], []], blindPair = '';   // [recommended, current], added up until either changes
  const say = (text, kind = '') => { $('try-result').className = `status ${kind}`; $('try-result').textContent = text; };

  function showTry(rounds, d, r, w) {
    shown = { rounds, d, r, w };
    $('mine-label').textContent = `Sensitivity you use now in ${game().name}`;
    $('mine').value = store.get(`flickwise-mine-${game().id}`) || '';
    say('');
  }
  // [recommended, current] in degrees per count. The second is missing if the box is empty.
  function pair() {
    const v = Number($('mine').value), g = game();
    store.set(`flickwise-mine-${g.id}`, v > 0 ? v : '');
    return v > 0 ? [shown.r.best, v * g.yaw] : [shown.r.best];
  }
  async function enterRange() {
    try { raw = await I.lock(G.canvas); } catch { say('The browser did not lock the cursor. Wait two seconds and try again.', 'warn'); return false; }
    playing = true; quitTo = 'results';
    show('play'); $('pause').hidden = true; $('bar').style.width = 0;
    return true;
  }
  function leaveRange() {
    playing = false; I.unlock(); show('results');
    $('try').scrollIntoView({ block: 'start' });
  }

  $('practice').addEventListener('click', async () => {
    const dpcs = pair(), g = game(), names = ['Recommended', 'Yours now'];
    if (!await enterRange()) return;
    $('hud').dataset.phase = 'practice';
    const stats = await G.practice(dpcs, ({ which, mode, stats: all }) => {
      const s = all[which], shots = s.hits + s.misses;
      const score = mode === 'track' ? (s.total ? `${Math.round(100 * s.on / s.total)}% on target` : 'Follow the target')
        : shots ? `${s.hits} hits, ${Math.round(100 * s.hits / shots)}% accuracy${s.hits ? `, ${(s.time / s.hits).toFixed(2)} s each` : ''}` : 'Click the targets';
      hudText(`1 flicks · 2 tracking${dpcs.length > 1 ? ' · Q swap sensitivity' : ''} · Esc finish`,
        `${names[which]}: ${M.dpcToGame(dpcs[which], g.yaw).toFixed(3)}`, score);
    });
    leaveRange();
    const lines = stats.map((s, i) => (s.hits ? `${names[i]}: ${s.hits} hits, ${Math.round(100 * s.hits / (s.hits + s.misses))}% accuracy, ${(s.time / s.hits).toFixed(2)} s each.` : '')).filter(Boolean);
    say(lines.length ? `${lines.join(' ')} Practice doesn't change your result.` : '');
  });

  // Four rounds, two at each sensitivity, in the order ABBA or BAAB so that warming up
  // or getting tired helps both equally. The screen never says which one is being played.
  $('blind').addEventListener('click', async () => {
    const dpcs = pair(), g = game(), { r, w } = shown;
    if (dpcs.length < 2) { say('Enter the sensitivity you use now first.', 'warn'); $('mine').focus(); return; }
    if (Math.abs(Math.log(dpcs[0] / dpcs[1])) < 0.05) { say('These two are within 5% of each other, which is too close to tell apart. You can keep the one you use now.', 'good'); return; }
    if (!await enterRange()) return;
    const me = ++runId, key = dpcs.map((x) => x.toFixed(6)).join() + g.id;
    if (key !== blindPair) { blindPair = key; blindRounds = [[], []]; }
    const order = Math.random() < 0.5 ? [0, 1, 1, 0] : [1, 0, 0, 1], done = [[], []];
    for (let n = 0; n < order.length;) {
      try {
        done[order[n]].push(await G.playRound(dpcs[order[n]], (p) => setHud(n + 1, order.length, p, true)));
        n++;
      } catch (e) {
        if (e.message !== 'stopped') throw e;
        await pause('Paused. This round will start again.');
        if (me !== runId) return;
      }
    }
    blindRounds = blindRounds.map((a, i) => [...a, ...done[i]]);
    leaveRange();
    const c = M.compare(...blindRounds, w, r.noise), v = dpcs.map((x) => M.dpcToGame(x, g.yaw).toFixed(3));
    const [win, lose] = c.aBetter ? v : [v[1], v[0]], pct = Math.round(c.gap * 100), count = blindRounds[0].length;
    if (c.sure) say(`${win} was better: you aimed about ${pct}% worse on ${lose}, over ${count} rounds each.${c.aBetter ? '' : ' That is the one you already use, so keep it.'}`, 'good');
    else say(`Too close to call after ${count} rounds each: ${win} was ahead by ${pct}%, which could be luck. Run it again to add more rounds, or keep the one you use now.`, 'warn');
  });

  /* ---------- results ---------- */
  function renderResults(rounds, d) {
    const w = game().weights, r = M.analyse(rounds, w), val = (x) => M.dpcToGame(x, game().yaw), name = game().name;
    $('best').textContent = val(r.best).toFixed(3);
    showTry(rounds, d, r, w);
    const runs = new Set(rounds.map((q) => q.run)).size;
    const unclear = r.openLow && r.openHigh, L = val(r.low).toFixed(3), H = val(r.high).toFixed(3);
    $('best-label').textContent = unclear ? `No clear best yet. Best guess for ${name}:` : `Your ${name} sensitivity`;
    $('best-range').textContent = unclear ? `We tested ${L} to ${H}, and your scores were too close or too uneven to pick a winner. If you already have a sensitivity you like in there, keep it.`
      : r.openLow ? `Your true best is most likely ${H} or lower. We didn't test low enough to say how much lower.`
      : r.openHigh ? `Your true best is most likely ${L} or higher. We didn't test high enough to say how much higher.`
      : `Your true best is most likely between ${L} and ${H}.`;
    $('run-count').textContent = `${runs > 1 ? `Combined from ${runs} runs (${rounds.length} rounds).` : `From one run (${rounds.length} rounds).`} ${r.openLow || r.openHigh ? 'Play again: the next run will test a wider spread.' : 'Play again to narrow the range.'}`;
    showSaved();
    $('best-cm').textContent = `${fmt(M.dpcToCm360(r.best, d))} cm for a full turn at ${d} DPI`;

    // Each game is scored with its own weights, so these are not just conversions of one number.
    $('games').innerHTML = M.GAMES.map((g) => {
      const q = M.analyse(rounds, g.weights), v = (x) => M.dpcToGame(x, g.yaw).toFixed(3);
      const range = q.openLow && q.openHigh ? 'not clear yet' : q.openLow ? `up to ${v(q.high)}` : q.openHigh ? `from ${v(q.low)}` : `${v(q.low)} – ${v(q.high)}`;
      return `<tr><th scope="row">${g.name}</th>
        <td>${v(q.best)} <button type="button" class="copy" data-copy="${v(q.best)}" aria-label="Copy ${g.name} sensitivity">Copy</button></td>
        <td>${range}</td><td>${fmt(M.dpcToCm360(q.best, d))} cm</td></tr>`;
    }).join('');

    $('games').querySelectorAll('.copy').forEach((b) => {
      b.onclick = async () => {
        try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch { b.textContent = 'Failed'; }
        setTimeout(() => { b.textContent = 'Copy'; }, 1500);
      };
    });

    const why = [];
    if (r.atEdge) why.push('Your best result was at the edge of what we tested, so your real best may be further out. Treat this as a rough guide.');
    else if (r.quality === 'high') why.push('Your scores got clearly worse on both sides of this number, so this is a solid result.');
    else if (r.quality === 'medium') why.push('There is a visible sweet spot, but one or two more runs would pin it down better.');
    else why.push('Your scores did not point clearly to one sensitivity. You may adapt well to anything, or it was a noisy run. Play another run when you are fresh.');
    if (r.instinct) {
      const diff = r.instinct.dpc / r.best;
      why.push(diff > 0.85 && diff < 1.18
        ? `Your first, instinctive flick movements point to ${val(r.instinct.dpc).toFixed(3)}, which agrees.`
        : `Your first, instinctive flick movements point to ${val(r.instinct.dpc).toFixed(3)}, which is ${diff > 1 ? 'higher' : 'lower'}. If the recommendation feels off, move a little that way.`);
    } else why.push('Your first flick movements adjusted to each sensitivity, so they did not reveal a separate instinctive one.');
    // What each kind of aiming says by itself, when it is clear enough to be worth showing.
    const parts = [['small corrections', 'small'], ['big flicks', 'big'], ['tracking', 'track']].map(([label, key]) => {
      const p = M.analyse(rounds, { small: 0, big: 0, track: 0, [key]: 1 });
      return p.curved && !p.openLow && !p.openHigh ? `${label} ${val(p.best).toFixed(3)}` : null;
    }).filter(Boolean);
    if (parts.length > 1) why.push(`Taken separately, your best was: ${parts.join(', ')}. These are rougher than the overall number.`);
    const loss = M.bigFlickLoss(rounds, r.best);
    if (loss !== null) why.push(loss < 0.03 ? 'Your big flicks are about as fast here as at any sensitivity you tried.'
      : `Your big flicks are about ${Math.round(loss * 100)}% slower here than at your fastest sensitivity for them. That is the price of better small corrections.`);
    why.push(`For ${name}, small corrections count for ${Math.round(w.small * 100)}% of the score, big flicks ${Math.round(w.big * 100)}% and tracking ${Math.round(w.track * 100)}%.`);
    if (raw === false) why.push('Raw input was not available, so mouse acceleration may have affected this.');
    $('why').innerHTML = why.map((w) => `<li>${w}</li>`).join('');

    drawChart(rounds, r, val);
    const low = Math.min(...r.cost);
    $('rounds').innerHTML = rounds.map((x, i) => ({ x, c: r.cost[i] })).sort((a, b) => a.x.dpc - b.x.dpc)
      .map(({ x, c }) => `<tr><th scope="row">${val(x.dpc).toFixed(3)}</th><td>${fmt(M.dpcToCm360(x.dpc, d))} cm</td>
        <td>${M.trimmedMean(M.smallFlicks(x).map((f) => f.time)).toFixed(2)} s</td><td>${M.trimmedMean(M.bigFlicks(x).map((f) => f.time)).toFixed(2)} s</td>
        <td>${x.flicks.reduce((s, f) => s + f.misses, 0)}</td>
        <td>${x.trackError.toFixed(2)}°</td><td>${Math.round(x.onTarget * 100)}%</td>
        <td>${c === low ? 'best' : `+${Math.round((Math.exp(c - low) - 1) * 100)}%`}</td></tr>`).join('');
  }

  // Dots = rounds, line = fitted curve, band = recommended range. X axis is logarithmic.
  function drawChart(rounds, r, val) {
    const W = 720, H = 340, L = 56, R = 20, T = 34, B = 48;
    const xs = rounds.map((q) => Math.log(q.dpc));
    const pad = 0.08, x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad;
    const base = Math.min(...r.cost, r.curve ? r.curve(r.best) : Infinity);
    const pct = (c) => (Math.exp(c - base) - 1) * 100;
    const top = Math.max(12, ...r.cost.map(pct)) * 1.12;
    const X = (dpc) => L + (Math.log(dpc) - x0) / (x1 - x0) * (W - L - R);
    const Y = (p) => H - B - Math.max(0, Math.min(top, p)) / top * (H - T - B);
    const step = [2, 5, 10, 20, 25, 50, 100, 200].find((s) => top / s <= 5) || 500;
    let s = '';
    if (!(r.openLow && r.openHigh)) s += `<rect x="${X(r.low)}" y="${T}" width="${X(r.high) - X(r.low)}" height="${H - T - B}" class="band"/>`;
    for (let p = 0; p <= top; p += step) s += `<line x1="${L}" x2="${W - R}" y1="${Y(p)}" y2="${Y(p)}" class="grid"/><text x="${L - 8}" y="${Y(p) + 4}" class="end">${p}%</text>`;
    let lastX = -99;
    for (const v of [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.7, 1, 1.5, 2, 3, 4, 5, 7, 10, 15, 20, 30]) {
      const px = X(v * game().yaw);
      if (px >= L && px <= W - R && px - lastX > 36) { s += `<text x="${px}" y="${H - B + 20}" class="mid">${v}</text>`; lastX = px; }
    }
    s += `<text x="${(L + W - R) / 2}" y="${H - 6}" class="mid">${game().name} sensitivity</text>`;
    if (r.curve) {
      const pts = [];
      for (let i = 0; i <= 80; i++) {
        const dpc = Math.exp(x0 + (x1 - x0) * i / 80), p = pct(r.curve(dpc));
        if (p <= top) pts.push(`${X(dpc).toFixed(1)},${Y(p).toFixed(1)}`);
      }
      s += `<polyline points="${pts.join(' ')}" class="curve"/>`;
    }
    s += `<line x1="${X(r.best)}" x2="${X(r.best)}" y1="${T}" y2="${H - B}" class="best"/>`;
    const lx = Math.max(L + 60, Math.min(W - R - 60, X(r.best)));
    s += `<text x="${lx}" y="${T - 12}" class="mid strong">${r.openLow && r.openHigh ? 'Best guess' : 'Best'}: ${val(r.best).toFixed(3)}</text>`;
    rounds.forEach((q, i) => {
      const p = pct(r.cost[i]);
      s += `<g class="pt" tabindex="0" data-tip="${val(q.dpc).toFixed(3)}: ${p < 0.5 ? 'as good as your best' : `${Math.round(p)}% worse than your best`}">
        <circle cx="${X(q.dpc)}" cy="${Y(p)}" r="16" class="hit"/><circle cx="${X(q.dpc)}" cy="${Y(p)}" r="6" class="dot"/></g>`;
    });
    $('chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="group" aria-label="How much worse you aimed at each sensitivity. The lowest point, ${val(r.best).toFixed(3)}, is best.">${s}</svg><div id="tip" hidden></div>`;
    const tip = $('tip');
    $('chart').querySelectorAll('.pt').forEach((g) => {
      const on = () => {
        const a = g.lastElementChild.getBoundingClientRect(), b = $('chart').getBoundingClientRect();
        tip.textContent = g.dataset.tip; tip.hidden = false;
        const half = tip.offsetWidth / 2;
        tip.style.left = `${Math.max(half, Math.min(b.width - half, a.left + a.width / 2 - b.left))}px`;
        tip.style.top = `${a.top - b.top - 8}px`;
      };
      const off = () => { tip.hidden = true; };
      g.addEventListener('mouseenter', on); g.addEventListener('focus', on);
      g.addEventListener('mouseleave', off); g.addEventListener('blur', off);
    });
  }

  window.flickwise = { renderResults, show }; // handy from the console and used by tests
})();
