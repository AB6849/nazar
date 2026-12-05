// Plays the notification chime through a hidden offscreen page.
const URL_PATH = 'ui/offscreen.html';
let creating = null;

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts?.length) return;
  creating ||= chrome.offscreen
    .createDocument({ url: URL_PATH, reasons: ['AUDIO_PLAYBACK'], justification: 'Play a short chime when a tracked price or stock changes.' })
    .finally(() => { creating = null; });
  await creating;
}

/** kind: 'soft' for ordinary changes, 'alert' for out of stock / below benchmark. */
export async function playChime(kind = 'soft', volume = 1) {
  if (!chrome.offscreen) return chrome.runtime.sendMessage({ target: 'page', type: 'chime', kind, volume }).catch(() => {});
  try {
    await ensureOffscreen();
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'chime', kind, volume });
  } catch {
    /* audio is a nice-to-have; never let it break a run */
  }
}
