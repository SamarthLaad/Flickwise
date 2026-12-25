# Flickwise

**If you've ever played Valorant, CS2 or any FPS, you know aim is everything, and the wrong sensitivity holds it back.** Flickwise finds the mouse sensitivity you aim best with, in about five minutes, free, in your browser.

**Try it: https://samarthlaad.github.io/flickwise/**

Sensitivity converters tell you what your current number is in another game. Flickwise helps you find the number in the first place. You make small corrections, flick to far targets and track a moving one while the sensitivity secretly changes between rounds. It then recommends a setting for Valorant, CS2, Apex Legends, Overwatch 2 and Fortnite, each scored for how that game plays, and shows why.

## Run it

Open `index.html` in Chrome or Edge on a computer with a mouse. There is nothing to install or build.

Run the tests with `node tests/test.js`.

## How it works

**1. Rounds.** First you scroll to a speed that feels comfortable, so the test works even if your DPI is wrong. Then you play nine rounds: five from 0.6× to 1.67× that speed, then four on both sides of the best area. If the best result is at the edge, up to four more rounds are added further out. The order is random and the sensitivity is hidden, so practice and expectation don't favour one setting.

**2. Score.** Each round mixes 7 small corrections (2-6°, on a head-sized target), 5 big flicks (12-45°) and 10 seconds of tracking. In tactical shooters, good crosshair placement means most shots need only a small correction. Those alone would favour a low sensitivity, because the hand hardly has to travel, so big flicks count equally. Everything is scored on time to hit, so being accurate but slow costs points:

| | Small corrections | Big flicks | Tracking |
|---|---|---|---|
| Valorant, CS2 | 40% | 40% | 20% |
| Apex, Overwatch 2, Fortnite | 15% | 40% | 45% |

These weights are a judgement about how the games play, not a measurement. Flick time starts when your hand moves, because sensitivity doesn't change your reaction time, and each miss adds 0.2 s. Each time is compared with how hard that flick was, `log2(distance / size + 1)` (Fitts's law). The best and worst flick of each kind are dropped, so one fluffed shot can't spoil a round. Logarithms are used so that "10% slower" and "10% less accurate" count equally before weighting.

**3. Best sensitivity.** A parabola is fitted to score against ln(sensitivity). Its lowest point is the recommendation. The range is every sensitivity where the curve could still be flat, given how noisy your rounds were (Fieller's method, 80% level). Runs are saved in the browser and fitted together, so playing again narrows it.

**4. Instinct check.** A flick is one fast throw followed by small corrections made by eye. Flickwise finds where the throw ends from the drop in mouse speed. It uses the big flicks only. Landing at 33° when the target was at 30° suggests the sensitivity is about 10% too high for your instinct. This helps choose the last four rounds and is shown as a second opinion.

**5. Conversion.** Games turn the camera by a fixed angle per mouse count:

| Game | Degrees per count at sensitivity 1 |
|---|---|
| Valorant | 0.07 |
| CS2, Apex Legends | 0.022 |
| Overwatch 2 | 0.0066 |
| Fortnite (per 1%) | 0.005555 |

`cm per full turn = 360 / (degrees per count × DPI) × 2.54`

## Trying the result

- **Practice:** free play at the recommended sensitivity. Press 1 for flicks, 2 for tracking, and Q to swap with the sensitivity you use now.
- **Blind test:** two rounds with each sensitivity, in the order ABBA or BAAB so that warming up or tiring helps both equally. It never shows which one you are playing. A winner is only named when the gap is larger than luck would usually produce (1.65 standard errors, using the noise measured in your own runs). Repeating the test adds to it.

Neither changes the recommendation.

## Raw input

Mouse acceleration would spoil the results, so Flickwise asks the browser for raw input with `requestPointerLock({ unadjustedMovement: true })`. If the browser refuses or ignores the request, the page says so and explains how to turn acceleration off.

## Graphics

The room is drawn by a small ray caster in `js/room.js`: for every pixel it works out which surface the ray hits and lights that point. Each line is softened by exactly one pixel, measured separately in both directions, so it stays sharp even at steep angles. If your computer can't keep up, the resolution drops in the pause before a round, never while you are being scored.

## Limits

- The maths is tested on simulated players, not yet on a group of real ones.
- People adapt to what they already use, so results lean towards your current sensitivity.
- Some people aim about equally well across a wide range. Flickwise then says there is no clear best, and tests a wider spread next time.
- One run is noisy. Two or three runs give a noticeably narrower range.
- Use the computer and mouse you play on. A Mac and a Windows PC can report very different movement.
- Zoomed and scoped sensitivity is not covered.

## Files

| File | What it does |
|---|---|
| `js/math.js` | All formulas: conversion, flick detection, curve fitting |
| `js/input.js` | Cursor lock and raw input check |
| `js/room.js` | The 3D room: a small ray caster written as a WebGL shader, with a self-check and a simple 2D fallback |
| `js/game.js` | Camera, flick rounds, tracking rounds |
| `js/app.js` | Setup, round order, results and chart |
| `tests/test.js` | Tests with simulated players |

Built by Samarth Laad with [Claude](https://claude.ai).
