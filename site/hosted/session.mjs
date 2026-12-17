// Only this origin's browser database holds camera state. A single transaction
// compares the session version, so delayed requests cannot undo sign-out.
export function browserStore(now = Date.now) {
  let opening;
  function open() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const request = indexedDB.open('glance-camera-session', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('viewer');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return opening;
  }
  async function change(update, includeIdle = false) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('viewer', 'readwrite');
      const store = tx.objectStore('viewer');
      const read = store.get('current');
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || Error('Session changed. Refresh and try again.'));
      read.onsuccess = () => {
        let current = read.result;
        // Keep only a fresh revision after expiry or logout. A login begun
        // before another tab signed in and out must not match empty state again.
        if (current?.status && !(current.expires > now())) {
          current = {revision:crypto.randomUUID()};
          store.put(current, 'current');
        }
        if (!update) {
          result = (current?.status || includeIdle) ? current ?? null : null;
          return;
        }
        if (update.expected !== (current?.revision ?? null)) {
          // Let expiry cleanup commit even when this write is stale.
          reject(Error('Session changed. Refresh and try again.'));
          return;
        }
        const next = {...update.value, revision:crypto.randomUUID()};
        store.put(next, 'current');
        if (update.value) result = next;
      };
    });
  }
  return {read: ({includeIdle} = {}) => change(null, includeIdle), save: (value, expected) => change({value, expected})};
}
