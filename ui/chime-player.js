// Nazar's chime, synthesised with Web Audio. Used by the hidden offscreen page and the always-on page.
// The sound is synthesised: soft sine "bell" notes with a quick attack and a long, gentle decay.

let ctx;

function bell(at, freq, { gain = 0.12, decay = 1.4 } = {}) {
  const osc = ctx.createOscillator();
  const overtone = ctx.createOscillator();
  const env = ctx.createGain();
  const overGain = ctx.createGain();
  osc.type = 'sine';
  overtone.type = 'sine';
  osc.frequency.value = freq;
  overtone.frequency.value = freq * 2.01; // a faint, slightly detuned octave gives it a glassy ring
  overGain.gain.value = 0.18;
  env.gain.setValueAtTime(0.0001, at);
  env.gain.exponentialRampToValueAtTime(gain, at + 0.012);
  env.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  osc.connect(env);
  overtone.connect(overGain).connect(env);
  env.connect(ctx.destination);
  osc.start(at);
  overtone.start(at);
  osc.stop(at + decay + 0.05);
  overtone.stop(at + decay + 0.05);
}

// soft: two rising notes (E5 → B5). alert: three notes (B5 → G#5 → E5), a touch more present.
const PHRASES = {
  soft: [[0, 659.25], [0.13, 987.77]],
  alert: [[0, 987.77], [0.14, 830.61], [0.28, 659.25]],
};

export async function play(kind = 'soft', volume = 1) {
  ctx ||= new AudioContext();
  if (ctx.state === 'suspended') await ctx.resume();
  const t = ctx.currentTime + 0.03;
  const gain = (kind === 'alert' ? 0.14 : 0.11) * Math.max(0, Math.min(1, volume));
  for (const [dt, f] of PHRASES[kind] || PHRASES.soft) bell(t + dt, f, { gain });
}

