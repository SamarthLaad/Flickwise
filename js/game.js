/*
 * game.js - the camera, the target, and the flick and tracking rounds.
 * room.js does the drawing.
 *
 * Camera: yaw (left/right) and pitch (up/down) in degrees. Each mouse count adds
 * `dpc` degrees, exactly as Valorant and CS2 do it.
 */
(function () {
  'use strict';
  const M = window.SensMath, RAD = Math.PI / 180;

  const CONFIG = {
    settleMs: 3000,                               // free look before each round, to feel the new sensitivity
    // Flick distances in degrees; same set every round, shuffled together.
    smallFlicks: [2, 2.5, 3, 3.5, 4, 5, 6],       // corrections, as after good crosshair placement
    bigFlicks: [12, 18, 26, 36, 45],             // up to the edge of the screen
    flickTimeoutMs: 3000,
    trackMs: 10000,
    trackGraceMs: 1000,                           // not scored: catching up with the target
    smallRadius: 0.55, bigRadius: 1.1, trackRadius: 1.4, // target size in degrees
    fov: 103,                                     // Valorant's horizontal field of view at 16:9
  };

  const Room = window.SensRoom, crosshair = document.getElementById('crosshair');
  const cam = { yaw: 0, pitch: 0, dpc: 0.02 };
  const target = { on: false, yaw: 0, pitch: 0, r: 1 };
  let phase = 'idle', raf = 0, active = null, flashUntil = 0, tracking = false;

  const resize = () => Room.resize(CONFIG.fov);
  window.addEventListener('resize', resize);

  const direction = (yaw, pitch) => [
    Math.sin(yaw * RAD) * Math.cos(pitch * RAD), Math.sin(pitch * RAD),
    Math.cos(yaw * RAD) * Math.cos(pitch * RAD)];
  // Angle between the crosshair and the target, in degrees.
  function aimError() {
    const a = direction(cam.yaw, cam.pitch), b = direction(target.yaw, target.pitch);
    return Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) / RAD;
  }

  /* ---------- sound ---------- */
  let audio = null;
  const sound = { on: true };
  // A short soft click made from scratch, so there are no sound files.
  function tick(freq) {
    if (!sound.on) return;
    try {
      audio = audio || new AudioContext();
      const t = audio.currentTime, osc = audio.createOscillator(), vol = audio.createGain();
      osc.type = 'triangle'; osc.frequency.setValueAtTime(freq, t); osc.frequency.exponentialRampToValueAtTime(freq * 0.6, t + 0.06);
      vol.gain.setValueAtTime(0.16, t); vol.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      osc.connect(vol).connect(audio.destination); osc.start(t); osc.stop(t + 0.1);
    } catch { /* no sound available */ }
  }
  const hitFeedback = (now) => { flashUntil = now + 90; tick(1150); };

  function draw() {
    Room.draw(cam, target.on ? direction(target.yaw, target.pitch) : null, target.r, tracking && aimError() < target.r);
    crosshair.classList.toggle('hit', performance.now() < flashUntil);
  }

  /* ---------- mouse ---------- */
  document.addEventListener('mousemove', (e) => {
    if (!active) return;
    cam.yaw += e.movementX * cam.dpc;
    cam.pitch = Math.max(-80, Math.min(80, cam.pitch - e.movementY * cam.dpc));
    if (active.onMove) active.onMove(e.timeStamp);
  });
  document.addEventListener('mousedown', (e) => {
    if (active && active.onShot && e.button === 0) active.onShot(performance.now());
  });

  /* ---------- running a round ---------- */
  // Runs `tick(now, dt)` every frame until it returns true. Rejects if stop() is called.
  function runPhase(name, handlers) {
    return new Promise((resolve, reject) => {
      phase = name; tracking = name === 'track';
      active = { ...handlers, reject };
      let last = performance.now();
      const frame = () => {
        const now = performance.now();
        const done = active.tick(now, now - last);
        last = now;
        draw();
        if (done) { active = null; target.on = false; resolve(); } else raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    });
  }
  function stop() {
    if (!active) return;
    cancelAnimationFrame(raf);
    const { reject } = active;
    active = null; target.on = false; phase = 'idle';
    reject(new Error('stopped'));
  }

  const settle = () => {
    const end = performance.now() + CONFIG.settleMs;
    return runPhase('settle', { tick: (now, dt) => { Room.adapt(dt, CONFIG.fov); return now >= end; } });
  };

  // Returns a function that puts up the next target, alternating near and far like the real rounds.
  function nearAndFar() {
    let near = false;
    return () => {
      near = !near;
      const side = Math.random() < 0.5 ? -1 : 1;
      Object.assign(target, near
        ? { on: true, r: CONFIG.smallRadius, yaw: cam.yaw + side * (2 + Math.random() * 4), pitch: cam.pitch + Math.random() * 2 - 1 }
        : { on: true, r: CONFIG.bigRadius, yaw: cam.yaw + side * (10 + Math.random() * 30), pitch: Math.random() * 6 - 3 });
    };
  }

  // Before the test: the player scrolls (or uses the arrow keys) until aiming feels
  // comfortable, and presses Enter. This makes the test work even if the DPI is wrong.
  async function tune(dpc) {
    cam.dpc = dpc; cam.pitch = 0;
    resize();
    let done = false;
    const change = (up) => {
      const next = cam.dpc * (up ? 1.08 : 1 / 1.08);
      cam.dpc = Math.min(1, Math.max(0.0005, next));
      if (active) active.onChange(cam.dpc);
    };
    const wheel = (e) => { e.preventDefault(); if (e.deltaY) change(e.deltaY < 0); };
    const key = (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); change(e.key === 'ArrowUp'); }
      if (e.key === 'Enter') { e.preventDefault(); done = true; }
    };
    document.addEventListener('wheel', wheel, { passive: false });
    document.addEventListener('keydown', key);
    const spawn = nearAndFar();
    spawn();
    try {
      await runPhase('tune', {
        tick: (now, dt) => { Room.adapt(dt, CONFIG.fov); return done; },
        onShot(now) { if (aimError() <= target.r) { hitFeedback(now); spawn(); } else tick(260); },
        onChange: (v) => { tune.last = v; },
      });
    } finally {
      document.removeEventListener('wheel', wheel);
      document.removeEventListener('keydown', key);
    }
    return cam.dpc;
  }

  async function flickPhase() {
    const results = [];
    // Half left, half right, in random order, so nobody can guess the side.
    const all = [...CONFIG.smallFlicks, ...CONFIG.bigFlicks];
    const sides = M.shuffle(all.map((_, i) => (i % 2 ? 1 : -1)));
    const dists = M.shuffle(all);
    // On a narrow window 45 degrees would be off screen, so stay inside the view.
    const edge = Math.atan(window.innerWidth / window.innerHeight * 9 / 16 * Math.tan(CONFIG.fov / 2 * RAD)) / RAD - 5;
    let shot = null, nextAt = performance.now() + 500, i = 0;

    const finish = (now, hit) => {
      const time = hit ? (now - shot.t0) / 1000 : CONFIG.flickTimeoutMs / 1000;
      const began = M.moveStart(shot.samples, shot.dist);
      const move = began === null ? time : time - (began - shot.t0) / 1000; // time without the reaction
      results.push({ time, move, misses: shot.misses, hit, dist: shot.dist, size: target.r, gain: M.flickGain(shot.samples, shot.dist) });
      shot = null; target.on = false; i++;
      nextAt = now + 300 + Math.random() * 300;
    };
    await runPhase('flick', {
      tick(now) {
        if (shot && now - shot.t0 > CONFIG.flickTimeoutMs) finish(now, false);
        if (!shot && i < dists.length && now >= nextAt) {
          const small = CONFIG.smallFlicks.includes(dists[i]);
          // Mostly sideways, a little up or down. Big flicks also bring the view back level.
          const tilt = (Math.random() - 0.5) * 0.9;
          const dx = sides[i] * Math.min(edge, dists[i]) * (small ? Math.cos(tilt) : 1);
          const up = small ? dists[i] * Math.sin(tilt) : Math.random() * 6 - 3 - cam.pitch;
          Object.assign(target, { on: true, r: small ? CONFIG.smallRadius : CONFIG.bigRadius, yaw: cam.yaw + dx, pitch: cam.pitch + up });
          const dist = Math.hypot(dx, up);
          shot = { t0: now, dist, ux: dx / dist, uy: up / dist, yaw: cam.yaw, pitch: cam.pitch,
            misses: 0, samples: [{ t: now, p: 0 }] };
        }
        return i >= dists.length;
      },
      onMove(t) { // progress along the straight line to the target
        if (shot) shot.samples.push({ t, p: (cam.yaw - shot.yaw) * shot.ux + (cam.pitch - shot.pitch) * shot.uy });
      },
      onShot(now) {
        if (!shot) return;
        if (aimError() <= target.r) { hitFeedback(now); finish(now, true); } else { shot.misses++; tick(260); }
      },
    });
    return results;
  }

  // The same smooth but unpredictable path every round, sometimes mirrored.
  function trackPath(ms = CONFIG.trackMs, seed = 7) {
    const rand = M.rng(seed), n = Math.ceil(ms / 1000 * 120) + 1, path = [];
    let x = 0, y = 0, v = 0, want = 25, left = 0.7, sign = 1;
    for (let k = 0; k < n; k++) {
      path.push([x, y]);
      left -= 1 / 120;
      if (left <= 0) {
        if (rand() < 0.6) sign = -sign;
        if (Math.abs(x) > 30) sign = -Math.sign(x);
        want = sign * (12 + rand() * 28);
        left = 0.5 + rand() * 0.7;
      }
      v += (want - v) * (1 / 120) / 0.08;        // ease into the new speed over ~80 ms
      x += v / 120;
      y = 2.5 * Math.sin(k / 120 * 1.7);
    }
    return path;
  }

  async function trackPhase() {
    const path = trackPath(), mirror = Math.random() < 0.5 ? -1 : 1;
    const yaw0 = cam.yaw, t0 = performance.now();
    let sum = 0, on = 0, total = 0;
    await runPhase('track', {
      tick(now, dt) {
        const t = now - t0, p = path[Math.min(path.length - 1, Math.floor(t / 1000 * 120))];
        Object.assign(target, { on: true, r: CONFIG.trackRadius, yaw: yaw0 + mirror * p[0], pitch: p[1] });
        if (t > CONFIG.trackGraceMs) {
          const e = aimError();
          sum += e * dt; total += dt; if (e <= target.r) on += dt;
        }
        return t >= CONFIG.trackMs;
      },
    });
    return { trackError: Math.max(0.05, sum / total), onTarget: on / total };
  }

  /*
   * PRACTICE: play freely for as long as you like. Nothing is scored for the result.
   * dpcs: one or two sensitivities; Q swaps between them. 1 = flicks, 2 = tracking.
   * onChange gets { which, mode, stats } whenever something on screen should change.
   */
  async function practice(dpcs, onChange) {
    const stats = dpcs.map(() => ({ hits: 0, misses: 0, time: 0, on: 0, total: 0 }));
    const spawn = nearAndFar(), path = trackPath(60000, Math.floor(Math.random() * 1e6));
    let which = 0, mode = 'flick', shownAt = 0, yaw0 = 0, reported = 0;
    const report = () => onChange({ which, mode, stats });
    const next = () => { spawn(); shownAt = performance.now(); };
    const restart = () => {
      cam.dpc = dpcs[which]; tracking = mode === 'track'; yaw0 = cam.yaw;
      if (mode === 'flick') next(); else shownAt = performance.now();
      report();
    };
    const key = (e) => {
      const k = e.key.toLowerCase();
      if (k === 'q' && dpcs.length > 1 && !e.repeat) which = 1 - which;
      else if (k === '1') mode = 'flick';
      else if (k === '2') mode = 'track';
      else return;
      e.preventDefault(); restart();
    };
    cam.pitch = 0; resize();
    document.addEventListener('keydown', key);
    try {
      const running = runPhase('practice', {
        tick(now, dt) {
          Room.adapt(dt, CONFIG.fov);
          if (mode === 'track') {
            // Walk along the path and back again, so it never ends and never jumps.
            const last = path.length - 1, k = Math.floor((now - shownAt) / 1000 * 120) % (2 * last);
            const p = path[k > last ? 2 * last - k : k];
            Object.assign(target, { on: true, r: CONFIG.trackRadius, yaw: yaw0 + p[0], pitch: p[1] });
            if (now - shownAt > CONFIG.trackGraceMs) {
              stats[which].total += dt; if (aimError() <= target.r) stats[which].on += dt;
            }
            if (now - reported > 500) { reported = now; report(); }
          }
          return false;
        },
        onShot(now) {
          if (mode !== 'flick') return;
          if (aimError() <= target.r) {
            stats[which].hits++; stats[which].time += (now - shownAt) / 1000;
            hitFeedback(now); next();
          } else { stats[which].misses++; tick(260); }
          report();
        },
      });
      restart();
      await running;
    } catch (e) {
      if (e.message !== 'stopped') throw e; // Esc is the normal way out
    } finally { document.removeEventListener('keydown', key); tracking = false; }
    return stats;
  }

  async function playRound(dpc, onPhase) {
    cam.dpc = dpc;
    cam.pitch = 0;
    resize();
    onPhase('settle'); await settle();
    onPhase('flick'); const flicks = await flickPhase();
    onPhase('track'); const track = await trackPhase();
    return { dpc, flicks, ...track };
  }

  window.SensGame = { CONFIG, canvas: Room.canvas, sound, tune, practice, playRound, stop, cam, target, get phase() { return phase; } };
})();
