const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const bn = n => String(n).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[d]);
const icon = name => `<svg><use href="#i-${name}"/></svg>`;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const A4_LONG = 841.89;                    // pt
const LOAD_LONG = 3000;                    // PDF page ও বড় ছবি এই মাপে নেওয়া হয় (px)

// opencv.js বড় (১১ MB), তাই পেজ দেখানোর পরে আলাদা করে load
const cvReady = new Promise((done, fail) => {
  const s = document.createElement('script');
  s.src = 'lib/opencv.js';
  s.onload = () => (cv.Mat ? done() : (cv.onRuntimeInitialized = () => done()));
  s.onerror = () => fail(new Error('lib/opencv.js পাওয়া যায়নি'));
  document.head.append(s);
});

let docs = [];                             // জমা থাকা সব scan, নতুনটা আগে (গঠন store.js এ)
let doc = null, pages = [];                // এখন খোলা scan ও তার page গুলো
let chosen = [];                           // তালিকায় বাছাই করা scan, বাছার ক্রমে

// ---------- ছবি ও canvas ----------
function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })];
}
const toJpeg = (c, q) => new Promise(done => c.toBlob(done, 'image/jpeg', q));

async function imageToCanvas(blob, long = LOAD_LONG * 1.34) {   // crop এ অংশ বাদ যায়, তাই একটু বড়
  const img = await createImageBitmap(blob);
  const k = Math.min(1, long / Math.max(img.width, img.height));
  const [c, x] = canvasOf(Math.round(img.width * k), Math.round(img.height * k));
  x.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return c;
}

function showImage(img, blob) {
  if (img.src) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(blob);
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// ---------- কাজের সারি: একটার পর একটা চলে, শেষে সমস্যা থাকলে জানায় ----------
let queue = Promise.resolve(), running = 0, troubles = [];
function say(text) {
  $('#status span').textContent = text;
  $('#status').hidden = !text;
}
function job(work) {
  if (!running++) troubles = [];
  document.body.classList.add('busy');
  queue = queue.then(work).catch(e => { console.error(e); troubles.push('কাজটি শেষ করা যায়নি।'); }).then(() => {
    if (--running) return;
    document.body.classList.remove('busy');
    say([...new Set(troubles)].join(' '));
  });
  return queue;
}

// ---------- ফাইল থেকে scan ----------
// target দিলে সেই scan এ page যোগ হয়, না দিলে নতুন scan
function addFiles(files, target, name) {
  if (!files.length) return;
  const d = target || startDoc(name || files[0].name.replace(/\.[^.]+$/, '') + ' (Scan)');
  open(d);
  return job(async () => {
    say('ফাইল খোলা হচ্ছে…');
    for (const f of files) {
      try {
        if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
          for await (const { canvas, longPt, i, n } of pdfPages(f)) {
            say(`Page ঠিক হচ্ছে: ${bn(i)} / ${bn(n)}`);
            await addPage(d, canvas, longPt);
          }
        } else {
          if (files.length > 1) say(`Page ঠিক হচ্ছে: ${bn(files.indexOf(f) + 1)} / ${bn(files.length)}`);
          else say('Page ঠিক হচ্ছে…');
          if (!await addPage(d, await imageToCanvas(f), A4_LONG)) troubles.push(NO_EDGE);
        }
      } catch (e) { cannotOpen(f, e); }
    }
    dropEmpty(d);
  });
}
const NO_EDGE = 'কাগজের কিনারা পাওয়া যায়নি, তাই পুরো ছবি রাখা হয়েছে। Page এর নিচের “কোনা” চেপে হাতে ঠিক করা যায়।';
function cannotOpen(f, e) {
  console.error(e);
  troubles.push(`খোলা যায়নি: ${f.name}${e.name === 'PasswordException' ? ' (password দেওয়া PDF)' : ''}।`);
}

async function* pdfPages(file) {
  // isEvalSupported: false → PDF এর ভেতরের কোনো code চলতে পারবে না
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i), size = page.getViewport({ scale: 1 });
    const longPt = Math.max(size.width, size.height);
    const viewport = page.getViewport({ scale: LOAD_LONG / longPt });
    const [canvas, canvasContext] = canvasOf(Math.round(viewport.width), Math.round(viewport.height));
    await page.render({ canvasContext, viewport, background: '#fff' }).promise;
    page.cleanup();
    yield { canvas, longPt, i, n: pdf.numPages };
  }
  await pdf.destroy();
}

async function addPage(d, canvas, longPt) {
  const page = { id: newId(), card: false, longPt, parts: [{ src: await toJpeg(canvas, 0.92), quad: null, rot: 0 }] };
  const found = await fix(page, canvas);
  await keep(d, page);
  return found;
}

// কার্ডের সামনে ও পেছনের ছবি → একটি A4 page
function addCard(shots) {
  const d = startDoc('ID Card ' + stamp());
  open(d);
  return job(async () => {
    say('কার্ড বসানো হচ্ছে…');
    const page = { id: newId(), card: true, longPt: A4_LONG, parts: [] };
    for (const f of shots) {
      try { page.parts.push({ src: await toJpeg(await imageToCanvas(f), 0.92), quad: null, rot: 0 }); }
      catch (e) { cannotOpen(f, e); }
    }
    if (page.parts.length) {
      if (!await fix(page)) troubles.push(NO_EDGE);
      await keep(d, page);
    }
    dropEmpty(d);
  });
}

// ---------- একটি page এর ছবি তৈরি। ফল: কাগজের কিনারা পাওয়া গেছে কি না ----------
async function fix(page, canvas) {
  await cvReady;
  await new Promise(r => setTimeout(r, 30));                    // আগে স্ক্রিনে অগ্রগতি দেখানোর সুযোগ
  const make = page.card ? Scan.crop : Scan.process, done = [];
  let all = true;
  for (const part of page.parts) {
    const from = canvas || await imageToCanvas(part.src);
    const { image, quad, found } = make(from.getContext('2d').getImageData(0, 0, from.width, from.height), asQuad(part.quad), part.rot);
    const [c, x] = canvasOf(image.width, image.height);
    x.putImageData(image, 0, 0);
    part.quad = quad;
    all = all && found;
    done.push(c);
  }
  const c = page.card ? layCards(done, page.parts) : done[0];
  Object.assign(page, { out: await toJpeg(c, 0.85), w: c.width, h: c.height });
  return all;
}
// জমা রাখলে Scan.FULL এর কপি হয়ে যায়, কিন্তু scan.js আসলটাই চেনে
const isFull = quad => quad.join() === Scan.FULL.join();
const asQuad = quad => (quad && isFull(quad) ? Scan.FULL : quad);

function layCards(cards, parts) {
  const mm = LOAD_LONG / 297, [c, x] = canvasOf(Math.round(210 * mm), LOAD_LONG);
  const LONG = 85.6, SHORT = 53.98, GAP = 18;                   // কার্ডের আন্তর্জাতিক মাপ (mm)
  const boxes = cards.map((card, i) => {
    const wide = card.width >= card.height, ratio = Math.max(card.width, card.height) / Math.min(card.width, card.height);
    const real = !isFull(parts[i].quad) && Math.abs(ratio / (LONG / SHORT) - 1) < 0.12;
    const short = real ? SHORT : LONG / ratio;                  // অন্য মাপের কাগজ হলে টেনে লম্বা করা হয় না
    return { w: (wide ? LONG : short) * mm, h: (wide ? short : LONG) * mm, r: real ? 3.2 * mm : 0 };
  });
  x.fillStyle = '#fff';
  x.fillRect(0, 0, c.width, c.height);
  x.imageSmoothingQuality = 'high';
  let y = (c.height - boxes.reduce((t, b) => t + b.h, GAP * mm * (boxes.length - 1))) / 2;
  boxes.forEach(({ w, h, r }, i) => {
    const left = (c.width - w) / 2;
    x.save();
    x.beginPath();
    x.roundRect(left, y, w, h, r);
    x.clip();
    x.drawImage(cards[i], left, y, w, h);
    x.restore();
    y += h + GAP * mm;
  });
  return c;
}

// ---------- জমা রাখা ----------
const date = new Intl.DateTimeFormat('bn-BD', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
function stamp() {
  const t = new Date(), two = n => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}.${two(t.getMinutes())}`;
}

function startDoc(name) {
  const d = { id: newId(), name, time: Date.now(), pages: [], bytes: 0, thumb: null };
  docs.unshift(d);
  return d;
}
function dropEmpty(d) {
  if (d.pages.length) return;
  docs = docs.filter(x => x !== d);
  renderLists();
  if (location.hash === '#doc/' + d.id) location.replace('#home');
}

// page নতুন হলে যোগ, পুরনো হলে বদল; সাথে সাথে device এ জমা
async function keep(d, page) {
  const size = page.parts.reduce((t, p) => t + p.src.size, page.out.size);
  d.bytes += size - (page.bytes || 0);
  page.bytes = size;
  if (!d.pages.includes(page.id)) d.pages.push(page.id);
  await touch(d, page, () => Store.save(d, page));
  if (doc !== d) return;
  if (!pages.some(p => p.id === page.id)) { pages.push(page); $('#pages').append(makeCard(page)); }
  refresh();
}

// scan বদলেছে: তারিখ, ছোট ছবি ও তালিকা নতুন করে, তারপর save
async function touch(d, first, save) {
  if (first && d.pages[0] === first.id) d.thumb = await toJpeg(await imageToCanvas(first.out, 420), 0.8);
  d.time = Date.now();
  docs = [d, ...docs.filter(x => x !== d)];
  try {
    await save();
    navigator.storage?.persist?.();        // জায়গা কম পড়লে browser যেন নিজে থেকে না মোছে
  } catch (e) {
    console.error(e);
    troubles.push('এই device এ জমা রাখা যায়নি, এখনই PDF download করে নিন।');
  }
  renderLists();
}

// ---------- একটি scan এর পেজ ----------
function open(d) {
  const hash = '#doc/' + d.id;
  if (location.hash === hash) return;
  if (at === 'camera') location.replace(hash); else location.hash = hash;
}

async function showDoc(d) {
  if (doc === d) return;
  doc = null;
  $('#pages').replaceChildren();
  $('#name').value = d.name;
  $('#add-shot').href = '#camera/scan/' + d.id;
  let list;
  do list = await Store.pages(d).catch(() => []); while (list.length && list.length !== d.pages.length);   // এর মধ্যে page যোগ হলে আবার
  if (location.hash !== '#doc/' + d.id) return;
  doc = d;
  pages = list.filter(Boolean);
  $('#pages').replaceChildren(...pages.map(makeCard));
  refresh();
}

function refresh() {
  pages.forEach((p, i) => { cardOf(p).querySelector('.no').textContent = bn(i + 1); });
  $('#meta').textContent = `${date.format(doc.time)} · ${bn(pages.length)} page · ${mb(doc.bytes)}`;
  $('#save span').textContent = 'PDF Download';
  $$('[data-page=doc] .bar .btn').forEach(b => { b.disabled = !pages.length; });
}
const mb = bytes => bn((bytes / 1048576).toFixed(1)) + ' MB';
const cardOf = page => document.getElementById('p-' + page.id);

function makeCard(page) {
  const li = $('#card').content.firstElementChild.cloneNode(true), tools = li.querySelector('.tools');
  li.id = 'p-' + page.id;
  li.querySelector('.shot').onclick = () => openView(page);
  const tool = (name, text, act, box) => {
    const b = document.createElement('button');
    b.innerHTML = icon(name) + text;
    b.onclick = act;
    box.append(b);
  };
  const rows = document.createElement('div');
  tools.append(rows);
  page.parts.forEach((part, i) => {
    const box = document.createElement('div');
    if (page.card) box.innerHTML = `<span>${i ? 'পেছনে' : 'সামনে'}</span>`;
    tool('crop', 'কোনা', () => openCrop(page, part), box);
    tool('turn', 'ঘোরান', () => redo(page, part, { rot: (part.rot + 1) % 4 }), box);
    rows.append(box);
  });
  tool('trash', 'বাদ', () => dropPage(page), tools);
  showImage(li.querySelector('img'), page.out);
  return li;
}

function redo(page, part, change) {
  if (running) return;
  const li = cardOf(page), d = doc;
  li.classList.add('wait');
  Object.assign(part, change);
  return job(async () => {
    await fix(page);
    await keep(d, page);
    showImage(li.querySelector('img'), page.out);
  }).then(() => li.classList.remove('wait'));
}

async function dropPage(page) {
  if (running) return;
  if (pages.length === 1) return dropDocs([doc], 'এটিই শেষ page। পুরো scan টি মুছবেন?');
  if (!await ask('এই page টি মুছবেন?')) return;
  const d = doc;
  pages = pages.filter(p => p !== page);
  cardOf(page).remove();
  d.pages = d.pages.filter(id => id !== page.id);
  d.bytes -= page.bytes;
  job(() => touch(d, pages[0], () => Store.dropPage(d, page.id)));
  refresh();
}

async function dropDocs(list, question) {
  if (running || !await ask(question)) return;
  docs = docs.filter(d => !list.includes(d));
  job(() => Store.remove(list));
  choose([]);
  renderLists();
  if (at === 'doc') location.replace('#files');
}

function ask(question) {
  const box = $('#ask');
  box.querySelector('p').textContent = question;
  box.returnValue = '';
  box.showModal();
  return new Promise(done => { box.onclose = () => done(box.returnValue === 'yes'); });
}

$('#name').onchange = e => {
  const name = e.target.value.trim(), d = doc;
  if (!d || !name) { e.target.value = d ? d.name : ''; return; }
  d.name = name;
  job(() => touch(d, null, () => Store.save(d)));
};
$('#name').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
$('#del-doc').onclick = () => doc && dropDocs([doc], `“${doc.name}” মুছবেন? মুছলে আর ফেরত আনা যাবে না।`);

// ---------- download ----------
$('#save').onclick = async () => {
  if (running) return;
  const list = await Promise.all(pages.map(async ({ out, w, h, longPt }) => {
    const k = longPt / Math.max(w, h);
    return { jpg: new Uint8Array(await out.arrayBuffer()), w, h, pw: w * k, ph: h * k };
  }));
  download(buildPdf(list), doc.name + '.pdf');
};
$('#save-jpg').onclick = () => { if (!running) saveJpgs(pages.map(p => p.out), doc.name); };

async function saveJpgs(blobs, name) {
  for (const [i, blob] of blobs.entries()) {
    download(blob, blobs.length > 1 ? `${name} - ${i + 1}.jpg` : `${name}.jpg`);
    await new Promise(r => setTimeout(r, 400));                 // একসাথে অনেকগুলো দিলে browser কিছু বাদ দেয়
  }
}

// PDF থেকে ছবি: যেমন আছে তেমন, জমা থাকে না
const pdfToJpg = file => job(async () => {
  const blobs = [];
  try {
    for await (const { canvas, i, n } of pdfPages(file)) {
      say(`ছবি তৈরি হচ্ছে: ${bn(i)} / ${bn(n)}`);
      blobs.push(await toJpeg(canvas, 0.92));
    }
  } catch (e) { return cannotOpen(file, e); }
  await saveJpgs(blobs, file.name.replace(/\.pdf$/i, ''));
  troubles.push(`${bn(blobs.length)}টি ছবি download হয়েছে।`);
});

// ---------- তালিকা: Recents ও Files ----------
let byName = false;
function renderLists() {
  const word = $('#find').value.trim().toLowerCase();
  const found = docs.filter(d => d.name.toLowerCase().includes(word));
  if (byName) found.sort((a, b) => a.name.localeCompare(b.name, 'bn', { numeric: true }));
  fill($('#recent'), docs.slice(0, 6));
  fill($('#all'), found);
  $('#none').textContent = word ? 'এই নামে কোনো scan নেই' : 'এখনো কোনো scan নেই';
  $('#total').textContent = `(${bn(found.length)})`;
  $('#n-docs').textContent = bn(docs.length);
  $('#n-pages').textContent = bn(docs.reduce((t, d) => t + d.pages.length, 0));
  $('#n-size').textContent = mb(docs.reduce((t, d) => t + d.bytes, 0));
  $('#wipe').disabled = !docs.length;
  paintChosen();
}

function fill(ul, list) {
  ul.querySelectorAll('img').forEach(i => URL.revokeObjectURL(i.src));
  ul.replaceChildren(...list.map(d => {
    const li = $('#row').content.firstElementChild.cloneNode(true);
    li.dataset.id = d.id;
    li.querySelector('a').href = '#doc/' + d.id;
    li.querySelector('b').textContent = d.name;
    li.querySelector('time').textContent = date.format(d.time);
    li.querySelector('.n').textContent = bn(d.pages.length);
    if (d.thumb) showImage(li.querySelector('img'), d.thumb);
    li.querySelector('.tick').setAttribute('aria-label', d.name + ' বাছুন');
    li.querySelector('.tick').onclick = () => choose(chosen.includes(d) ? chosen.filter(x => x !== d) : [...chosen, d]);
    return li;
  }));
  ul.hidden = !list.length;
}

function choose(list) { chosen = list; paintChosen(); }
function paintChosen() {
  $$('.docs li').forEach(li => {
    const i = chosen.findIndex(d => d.id === li.dataset.id), tick = li.querySelector('.tick');
    tick.setAttribute('aria-checked', i >= 0);
    tick.textContent = i >= 0 ? bn(i + 1) : '';
  });
  $('#chosen').hidden = !chosen.length;
  $('#chosen b').textContent = bn(chosen.length) + 'টি বাছাই';
  $('#merge').disabled = chosen.length < 2;
}
$('#unpick').onclick = () => choose([]);
$('#del-many').onclick = () => dropDocs(chosen, `${bn(chosen.length)}টি scan মুছবেন? মুছলে আর ফেরত আনা যাবে না।`);
$('#wipe').onclick = () => dropDocs(docs, `জমা থাকা ${bn(docs.length)}টি scan ই মুছবেন? মুছলে আর ফেরত আনা যাবে না।`);

$('#merge').onclick = () => {
  if (running) return;
  const from = chosen, d = startDoc(from[0].name + ' (Merge)');
  job(async () => {
    say('PDF জোড়া হচ্ছে…');
    const all = (await Promise.all(from.map(Store.pages))).flat().filter(Boolean).map(p => ({ ...p, id: newId() }));
    Object.assign(d, { pages: all.map(p => p.id), bytes: all.reduce((t, p) => t + p.bytes, 0) });
    await touch(d, all[0], () => Store.save(d, ...all));
    open(d);
  });
};

$('#find').oninput = renderLists;
$('#sort').onclick = () => { byName = !byName; paintSort(); renderLists(); };
const paintSort = () => $('#sort').setAttribute('aria-label', $('#sort').title = byName ? 'এখন নাম অনুযায়ী সাজানো' : 'এখন নতুন আগে সাজানো');
$('#layout').onclick = () => { $('#all').classList.toggle('grid'); paintLayout(); };
const paintLayout = () => {
  const grid = $('#all').classList.contains('grid');
  $('#layout use').setAttribute('href', grid ? '#i-list' : '#i-grid');
  $('#layout').setAttribute('aria-label', $('#layout').title = grid ? 'তালিকা আকারে দেখুন' : 'ছবি আকারে দেখুন');
};
paintSort();
paintLayout();

// ---------- বড় করে দেখা, আগে/পরে ----------
let shown, shownPart, before;
function openView(page) {
  shown = page;
  before = true;
  $('#flip').click();
  $('#flip').hidden = page.card;
  $('#view').showModal();
}
$('#flip').onclick = () => {
  before = !before;
  showImage($('#view img'), before ? shown.parts[0].src : shown.out);
  $('#flip').textContent = before ? 'ঠিক করা ছবি দেখুন' : 'আগের ছবি দেখুন';
};

// ---------- হাতে কোনা ঠিক করা ----------
const dots = $$('#crop i');
let corners;
function openCrop(page, part) {
  if (running) return;
  shown = page;
  shownPart = part;
  corners = part.quad.map(p => [...p]);
  showImage($('#crop img'), part.src);
  drawCorners();
  $('#crop').showModal();
}
function drawCorners() {
  corners.forEach(([x, y], i) => { dots[i].style.left = x * 100 + '%'; dots[i].style.top = y * 100 + '%'; });
  $('#crop polygon').setAttribute('points', corners.map(p => p.join()).join(' '));
}
dots.forEach((dot, i) => {
  dot.onpointerdown = e => { dot.setPointerCapture(e.pointerId); e.preventDefault(); };
  dot.onpointermove = e => {
    if (!dot.hasPointerCapture(e.pointerId)) return;
    const b = $('#crop img').getBoundingClientRect(), unit = v => Math.min(1, Math.max(0, v));
    corners[i] = [unit((e.clientX - b.left) / b.width), unit((e.clientY - b.top) / b.height)];
    drawCorners();
  };
});
$('#whole').onclick = () => { corners = Scan.FULL.map(p => [...p]); drawCorners(); };
$('#apply').onclick = () => {
  $('#crop').close();
  redo(shown, shownPart, { quad: corners });
};
$$('dialog .close').forEach(b => { b.onclick = () => b.closest('dialog').close(); });

// ---------- পেজ বদল (#home, #files, #tools, #me, #doc/<id>, #camera/<scan|id>/<doc id>) ----------
let at = 'home';
function route() {
  const [name, a, b] = location.hash.slice(1).split('/');
  const page = $$('[data-page]').find(p => p.dataset.page === name) || $('[data-page=home]');
  const d = docs.find(x => x.id === (page.dataset.page === 'doc' ? a : b));
  if (page.dataset.page === 'doc' && !d) return location.replace('#home');
  const last = at;
  at = document.body.dataset.at = page.dataset.page;
  $$('[data-page]').forEach(p => { p.hidden = p !== page; });
  $$('#nav a').forEach(l => {
    if (l.hash === '#' + (at === 'doc' ? 'files' : at)) l.setAttribute('aria-current', 'page');
    else l.removeAttribute('aria-current');
  });
  $('meta[name=theme-color]').content = at === 'camera' ? '#000000' : '#f4f7f6';
  scrollTo(0, 0);
  choose([]);
  if (last === 'camera') Camera.close();
  if (at !== 'doc') doc = null;
  if (at === 'doc') showDoc(d);
  if (at === 'camera') Camera.open(a === 'id' ? 'id' : 'scan', d);
  if (at === 'files') {
    $('#merge-tip').hidden = a !== 'merge';
    if (a === 'find') $('#find').focus();
  }
}

// ---------- input ----------
document.addEventListener('click', e => {
  const b = e.target.closest('[data-pick]');
  if (b) $('#in-' + b.dataset.pick).click();
});
for (const kind of ['files', 'images', 'capture', 'pdf']) {
  $('#in-' + kind).onchange = e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    if (kind === 'pdf') pdfToJpg(files[0]);
    else if (at === 'camera') Camera.take(files);
    else addFiles(files, doc);
  };
}
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('over'); });
addEventListener('drop', e => {
  e.preventDefault();
  document.body.classList.remove('over');
  addFiles([...e.dataTransfer.files], doc);
});
$('#status button').onclick = () => say('');

addEventListener('DOMContentLoaded', async () => {
  try { docs = (await Store.docs()).sort((a, b) => b.time - a.time); }
  catch (e) { console.error(e); say('এই browser এ scan জমা রাখা যাচ্ছে না, তাই কাজ শেষে PDF download করে নিন।'); }
  renderLists();
  route();
  addEventListener('hashchange', route);
});

if (location.protocol.startsWith('http')) navigator.serviceWorker?.register('sw.js');
