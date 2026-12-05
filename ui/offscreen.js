// Hidden page whose only job is to play Nazar's chime (service workers can't play audio).
import { play } from './chime-player.js';

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== 'offscreen' || msg.type !== 'chime') return false;
  play(msg.kind, msg.volume);
  return false;
});
