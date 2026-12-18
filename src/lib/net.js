// When the internet drops, work waits for it to come back and then goes on, instead of failing.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Did the request fail because there was no connection (not because the service said no)? */
export function isNetworkError(e) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return /Failed to fetch|NetworkError|Load failed|network (error|connection)|ERR_INTERNET|ERR_NETWORK|ERR_CONNECTION|ECONNRESET|ETIMEDOUT|fetch failed/i
    .test(String(e?.message || e || ''));
}

/**
 * Wait until the browser is online again, then a little longer (the n-th time in a row: longer still),
 * so a flaky connection is not hammered. Shows a countdown through onStatus.
 */
export async function waitForInternet(n, onStatus) {
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
  while (offline()) {
    onStatus?.('⚠ អ៊ីនធឺណិតដាច់ — កំពុងរង់ចាំភ្ជាប់វិញ ហើយនឹងបន្តពីកន្លែងដែលឈប់ដោយខ្លួនឯង…');
    await new Promise((resolve) => {
      const done = () => { window.removeEventListener('online', done); resolve(); };
      window.addEventListener('online', done);
      setTimeout(done, 5000); // check again even if the event never comes
    });
  }
  const wait = Math.min(30, 2 * 2 ** Math.min(n, 4)); // 2, 4, 8, 16, 30 s
  for (let left = wait; left > 0; left--) {
    onStatus?.(`⚠ ភ្ជាប់អ៊ីនធឺណិតមិនបាន — ព្យាយាមម្តងទៀតក្នុង ${left} វិនាទី (មិនបាត់អ្វីដែលធ្វើរួចទេ)…`);
    await sleep(1000);
  }
}
