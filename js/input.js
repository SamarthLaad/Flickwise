/*
 * input.js - locks the cursor and works out whether we are getting RAW mouse input.
 *
 * Raw input means the numbers come from the mouse itself, before Windows or macOS
 * applies acceleration. We ask with requestPointerLock({ unadjustedMovement: true }).
 * There are three possible outcomes:
 *   granted      -> the promise resolves                          -> raw
 *   refused      -> the promise rejects with NotSupportedError    -> not raw
 *   not a thing  -> older browsers silently ignore the option     -> not raw
 * The last one is sneaky. To catch it, the option is a getter: if the browser never
 * reads it, the browser does not know about it.
 */
(function () {
  'use strict';

  const canLock = 'requestPointerLock' in Element.prototype;

  // Waits for the lock itself, not for 'pointerlockerror': Chrome fires that event a few
  // milliseconds AFTER refusing raw input, which would wrongly cancel our second try.
  function waitForLock(el) {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (document.pointerLockElement !== el) return;
        clearTimeout(timer);
        document.removeEventListener('pointerlockchange', check);
        resolve();
      };
      const timer = setTimeout(() => {
        document.removeEventListener('pointerlockchange', check);
        reject(new Error('The browser did not lock the cursor'));
      }, 1500);
      document.addEventListener('pointerlockchange', check);
      check();
    });
  }

  // Must be called from a click. Resolves to true (raw) or false (not raw).
  async function lock(el) {
    let optionWasRead = false;
    const options = { get unadjustedMovement() { optionWasRead = true; return true; } };
    try {
      await el.requestPointerLock(options);
    } catch (err) {
      if (err.name !== 'NotSupportedError') throw err;
      await el.requestPointerLock();   // second try, without raw input
      await waitForLock(el);
      return false;
    }
    await waitForLock(el);
    return optionWasRead;
  }

  const unlock = () => document.pointerLockElement && document.exitPointerLock();

  window.SensInput = { canLock, lock, unlock };
})();
