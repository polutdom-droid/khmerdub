// Work in progress is kept in the browser (IndexedDB), so a refresh, a closed tab or a crash loses nothing:
// the chosen file, the lines, the parts still to translate, and every voice clip already made.

const DB = 'khmerdub';
let opening;

function db() {
  opening ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('project');
      req.result.createObjectStore('clips');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

async function run(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// Storage problems (private mode, disk full) must never stop the real work.
const safe = (p, fallback) => p.catch((e) => { console.warn('Could not use browser storage:', e); return fallback; });

// The file has its own entry, so saving a line does not write a whole video again.
const read = (key) => safe(run('project', 'readonly', (s) => s.get(key)), null);
const put = (data, key = 'current') => safe(run('project', 'readwrite', (s) => s.put(data, key)));

export async function loadProject() {
  const cur = await read('current');
  return cur && { ...cur, file: cur.file || await read('file') };
}

// Writes happen one after another, in the order they were asked for.
let pending = Promise.resolve();
const queue = (fn) => (pending = pending.then(fn, fn));

/** A new project (a new file chosen): replaces the old one. */
export const saveProject = ({ file, ...data }) => queue(async () => {
  await safe(run('project', 'readwrite', (s) => s.clear()));
  await put(file, 'file');
  await put(data);
});

/** Only the parts that changed: the file itself is written once, not with every line. */
export const updateProject = (patch) => queue(async () => {
  const cur = await read('current');
  if (cur) await put({ ...cur, ...patch, saved: Date.now() });
});

export const clearClips = () => safe(run('clips', 'readwrite', (s) => s.clear()));
export const loadClip = (key) => safe(run('clips', 'readonly', (s) => s.get(key)), undefined);
export const saveClip = (key, bytes) => safe(run('clips', 'readwrite', (s) => s.put(bytes, key)));
