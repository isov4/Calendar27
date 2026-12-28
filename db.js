// Offline-first IndexedDB storage + 3-way conflict-safe merge engine
const LocalStore = (() => {
  const DB_NAME = 'dziennik_2027_db';
  const DB_VERSION = 1;
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function getKV(key) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function setKV(key, val) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getPhoto(id) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readonly');
      const req = tx.objectStore('photos').get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function setPhoto(id, encBuffer, synced = false) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite');
      tx.objectStore('photos').put({ id, encBuffer, synced }, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deletePhoto(id) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite');
      tx.objectStore('photos').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getUnsyncedPhotos() {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readonly');
      const req = tx.objectStore('photos').getAll();
      req.onsuccess = () => resolve((req.result || []).filter(p => !p.synced));
      req.onerror = () => reject(req.error);
    });
  }

  function createEmptyData() {
    return {
      version: 1,
      year: 2027,
      habits: [],   // { id, name, startDate, endDate, updatedAt }
      tasks: [],    // { id, title, assignedDate, completedDate, deleted, updatedAt }
      days: {},     // '2027-MM-DD': { note, noteUpdatedAt, checks: {habitId: bool}, checksUpdatedAt: {habitId: iso}, photos: [{id, name, addedAt, deleted}] }
      updatedAt: new Date().toISOString()
    };
  }

  // Merge two notes safely: NEVER overwrite divergent offline edits; append instead.
  function mergeNotes(localNote, remoteNote, baseNote) {
    const l = (localNote || '').trim();
    const r = (remoteNote || '').trim();
    const b = (baseNote || '').trim();

    if (l === r) return localNote || '';
    if (l === b) return remoteNote || '';
    if (r === b) return localNote || '';

    // Both changed independently offline:
    if (!l) return remoteNote || '';
    if (!r) return localNote || '';
    if (r.includes(l)) return remoteNote;
    if (l.includes(r)) return localNote;

    return `${remoteNote.trimEnd()}\n\n---\n${localNote.trimStart()}`;
  }

  function mergeById(localArr = [], remoteArr = []) {
    const map = new Map();
    for (const item of remoteArr) map.set(item.id, item);
    for (const item of localArr) {
      const existing = map.get(item.id);
      if (!existing || (item.updatedAt || '') > (existing.updatedAt || '')) {
        map.set(item.id, item);
      }
    }
    return Array.from(map.values());
  }

  function mergePhotos(localPhotos = [], remotePhotos = []) {
    const map = new Map();
    for (const p of remotePhotos) map.set(p.id, { ...p });
    for (const p of localPhotos) {
      const ex = map.get(p.id);
      if (!ex) {
        map.set(p.id, { ...p });
      } else {
        map.set(p.id, {
          ...ex,
          ...p,
          deleted: Boolean(ex.deleted || p.deleted)
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => (a.addedAt || '').localeCompare(b.addedAt || ''));
  }

  function mergeDatabases(localDb, remoteDb, baseNotesMap = {}) {
    const merged = createEmptyData();
    merged.habits = mergeById(localDb.habits, remoteDb.habits);
    merged.tasks = mergeById(localDb.tasks, remoteDb.tasks);

    const allDates = new Set([
      ...Object.keys(localDb.days || {}),
      ...Object.keys(remoteDb.days || {})
    ]);

    for (const date of allDates) {
      const ld = (localDb.days && localDb.days[date]) || {};
      const rd = (remoteDb.days && remoteDb.days[date]) || {};
      const baseNote = baseNotesMap[date] || '';

      const mergedNote = mergeNotes(ld.note, rd.note, baseNote);

      const checks = {};
      const checksUpdatedAt = {};
      const allHabitIds = new Set([
        ...Object.keys(ld.checks || {}),
        ...Object.keys(rd.checks || {})
      ]);
      for (const hid of allHabitIds) {
        const lt = (ld.checksUpdatedAt && ld.checksUpdatedAt[hid]) || '';
        const rt = (rd.checksUpdatedAt && rd.checksUpdatedAt[hid]) || '';
        if (lt >= rt) {
          checks[hid] = Boolean(ld.checks && ld.checks[hid]);
          checksUpdatedAt[hid] = lt;
        } else {
          checks[hid] = Boolean(rd.checks && rd.checks[hid]);
          checksUpdatedAt[hid] = rt;
        }
      }

      merged.days[date] = {
        note: mergedNote,
        noteUpdatedAt: (ld.noteUpdatedAt || '') >= (rd.noteUpdatedAt || '')
          ? (ld.noteUpdatedAt || new Date().toISOString())
          : (rd.noteUpdatedAt || new Date().toISOString()),
        checks,
        checksUpdatedAt,
        photos: mergePhotos(ld.photos, rd.photos)
      };
    }

    merged.updatedAt = new Date().toISOString();
    return merged;
  }

  return {
    getKV, setKV,
    getPhoto, setPhoto, deletePhoto, getUnsyncedPhotos,
    createEmptyData, mergeDatabases
  };
})();
