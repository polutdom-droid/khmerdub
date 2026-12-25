// Phones and tablets have little memory and pause pages in the background, so some work is done differently there.
const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;

export const isPhone = /Android|iPhone|iPad|iPod/i.test(ua)
  || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1); // iPads say they are Macs

/** Opened inside Facebook, Messenger, Telegram…: choosing and saving files often does not work there. */
export const isInAppBrowser = /FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|TikTok|musical_ly|BytedanceWebview|; wv\)/i.test(ua);

/** Keep the screen on; returns a function that lets it sleep again. */
export function keepAwake() {
  let lock = null;
  let ended = false;
  const ask = async () => {
    if (ended || document.visibilityState !== 'visible') return;
    try {
      const l = await navigator.wakeLock?.request('screen');
      if (ended) l?.release(); else lock = l;
    } catch { /* not allowed or not supported: work goes on without it */ }
  };
  ask();
  document.addEventListener('visibilitychange', ask); // the lock is lost when the page is hidden
  return () => {
    ended = true;
    document.removeEventListener('visibilitychange', ask);
    lock?.release().catch(() => {});
  };
}

/** Can this file be handed to the phone's own share/save menu? */
export function canShareFile(file) {
  try { return isPhone && !!navigator.canShare?.({ files: [file] }); } catch { return false; }
}
