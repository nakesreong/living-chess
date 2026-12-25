/**
 * Subtle synthesized wooden chess & council sound effects (Web Audio API, 0 assets)
 */
window.ChessSound = (function () {
  let ctx = null;
  let muted = false;

  function ensureCtx() {
    if (muted) return null;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) ctx = new AudioCtx();
    }
    if (ctx && ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone(freq, duration, type = 'triangle', gainVal = 0.14, delay = 0) {
    const c = ensureCtx();
    if (!c) return;
    const t = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq * 0.55), t + duration);
    g.gain.setValueAtTime(gainVal, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(t);
    osc.stop(t + duration);
  }

  return {
    setMuted(v) { muted = Boolean(v); },
    isMuted() { return muted; },
    move() {
      tone(210, 0.075, 'triangle', 0.16, 0);
      tone(120, 0.06, 'sine', 0.12, 0.015);
    },
    capture() {
      tone(340, 0.09, 'sawtooth', 0.12, 0);
      tone(140, 0.11, 'triangle', 0.18, 0.02);
    },
    veto() {
      tone(190, 0.12, 'square', 0.09, 0);
      tone(145, 0.18, 'sawtooth', 0.1, 0.11);
    },
    check() {
      tone(660, 0.14, 'sine', 0.12, 0);
      tone(880, 0.2, 'sine', 0.1, 0.09);
    },
    accept() {
      tone(420, 0.09, 'sine', 0.1, 0);
      tone(580, 0.14, 'sine', 0.11, 0.07);
    },
    takeover() {
      tone(220, 0.12, 'sawtooth', 0.11, 0);
      tone(330, 0.14, 'sawtooth', 0.11, 0.09);
      tone(440, 0.2, 'triangle', 0.12, 0.18);
    },
    vindicated() {
      tone(523, 0.1, 'sine', 0.1, 0);
      tone(659, 0.1, 'sine', 0.1, 0.08);
      tone(784, 0.2, 'sine', 0.12, 0.16);
    }
  };
})();
