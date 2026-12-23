// Scan গুলো এই device এর browser এ জমা রাখা (IndexedDB)। কিছুই internet এ যায় না।
// docs: { id, name, time, pages: [page id…], bytes, thumb }
// pages: { id, card, parts: [{ src, quad, rot }], out, w, h, longPt, bytes }
const Store = (() => {
  const db = new Promise((done, fail) => {
    const q = indexedDB.open('s-scanner', 1);
    q.onupgradeneeded = () => ['docs', 'pages'].forEach(n => q.result.createObjectStore(n, { keyPath: 'id' }));
    q.onsuccess = () => done(q.result);
    q.onerror = () => fail(q.error);
  });
  db.catch(() => {});                          // ভুলটা ব্যবহারের সময় ধরা হয়

  // fn এর সব কাজ একসাথে হয়, অথবা কিছুই হয় না
  async function tx(mode, fn) {
    const t = (await db).transaction(['docs', 'pages'], mode);
    const out = fn(t.objectStore('docs'), t.objectStore('pages'));
    return new Promise((done, fail) => {
      t.oncomplete = () => done(out);
      t.onabort = () => fail(t.error);
    });
  }

  return {
    docs: async () => (await tx('readonly', d => d.getAll())).result,
    pages: async doc => (await tx('readonly', (d, p) => doc.pages.map(id => p.get(id)))).map(q => q.result),
    save: (doc, ...pages) => tx('readwrite', (d, p) => { d.put(doc); pages.forEach(x => p.put(x)); }),
    dropPage: (doc, id) => tx('readwrite', (d, p) => { d.put(doc); p.delete(id); }),
    remove: docs => tx('readwrite', (d, p) => docs.forEach(x => { d.delete(x.id); x.pages.forEach(id => p.delete(id)); })),
  };
})();
