const $ = s => document.querySelector(s);
const bn = n => String(n).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[d]);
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

// প্রতিটি page: { src (মূল ছবি, blob), out (ঠিক করা ছবি, blob), w, h, quad, rot, longPt, li }
let pages = [], fileName = 'Scan', busy = false;

// ---------- ছবি ও canvas ----------
function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })];
}
const toJpeg = (c, q) => new Promise(done => c.toBlob(done, 'image/jpeg', q));

async function imageToCanvas(blob) {
  const img = await createImageBitmap(blob);
  const k = Math.min(1, LOAD_LONG * 1.34 / Math.max(img.width, img.height));  // crop এ অংশ বাদ যায়, তাই একটু বড়
  const [c, x] = canvasOf(Math.round(img.width * k), Math.round(img.height * k));
  x.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return c;
}

// ---------- ফাইল নেওয়া ----------
async function addFiles(list) {
  const files = [...list];
  if (!files.length || busy) return;
  busy = true;
  document.body.classList.add('busy');
  if (!pages.length) fileName = files[0].name.replace(/\.[^.]+$/, '');
  const failed = [];
  for (const f of files) {
    try {
      say('ফাইল খোলা হচ্ছে…');
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) await addPdf(f);
      else await addPage(await imageToCanvas(f), A4_LONG);
    } catch (e) {
      console.error(e);
      failed.push(e.name === 'PasswordException' ? `${f.name} (password দেওয়া PDF)` : f.name);
    }
  }
  busy = false;
  document.body.classList.remove('busy');
  say(failed.length ? `খোলা যায়নি: ${failed.join(', ')}` : '');
  refresh();
}

async function addPdf(file) {
  // isEvalSupported: false → PDF এর ভেতরের কোনো code চলতে পারবে না
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
  for (let i = 1; i <= pdf.numPages; i++) {
    say(`Page ঠিক হচ্ছে: ${bn(i)} / ${bn(pdf.numPages)}`);
    const page = await pdf.getPage(i), size = page.getViewport({ scale: 1 });
    const longPt = Math.max(size.width, size.height);
    const viewport = page.getViewport({ scale: LOAD_LONG / longPt });
    const [c, canvasContext] = canvasOf(Math.round(viewport.width), Math.round(viewport.height));
    await page.render({ canvasContext, viewport, background: '#fff' }).promise;
    page.cleanup();
    await addPage(c, longPt);
  }
  await pdf.destroy();
}

async function addPage(canvas, longPt) {
  const page = { src: await toJpeg(canvas, 0.92), quad: null, rot: 0, longPt };
  await fix(page, canvas);
  page.li = makeCard(page);
  pages.push(page);
  $('#pages').append(page.li);
  refresh();
}

async function fix(page, canvas) {
  await cvReady;
  await new Promise(r => setTimeout(r, 30));                    // আগে স্ক্রিনে অগ্রগতি দেখানোর সুযোগ
  canvas = canvas || await imageToCanvas(page.src);
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const { image, quad } = Scan.process(data, page.quad, page.rot);
  const [c, x] = canvasOf(image.width, image.height);
  x.putImageData(image, 0, 0);
  Object.assign(page, { out: await toJpeg(c, 0.85), w: c.width, h: c.height, quad });
}

// ---------- page এর তালিকা ----------
function makeCard(page) {
  const li = $('#card').content.firstElementChild.cloneNode(true);
  li.querySelector('.shot').onclick = () => openView(page);
  li.querySelector('.crop').onclick = () => openCrop(page);
  li.querySelector('.turn').onclick = () => redo(page, { rot: (page.rot + 1) % 4 });
  li.querySelector('.del').onclick = () => { pages = pages.filter(p => p !== page); li.remove(); refresh(); };
  showImage(li.querySelector('img'), page.out);
  return li;
}

async function redo(page, change) {
  if (busy) return;
  busy = true;
  document.body.classList.add('busy');
  page.li.classList.add('wait');
  Object.assign(page, change);
  await fix(page);
  showImage(page.li.querySelector('img'), page.out);
  page.li.classList.remove('wait');
  document.body.classList.remove('busy');
  busy = false;
}

function showImage(img, blob) {
  if (img.src) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(blob);
}

function say(text) {
  $('#status').textContent = text;
  $('#status').hidden = !text;
}

function refresh() {
  pages.forEach((p, i) => { p.li.querySelector('.no').textContent = bn(i + 1); });
  $('#bar').hidden = !pages.length;
  $('#save').textContent = `PDF Download (${bn(pages.length)} page)`;
}

// ---------- বড় করে দেখা, আগে/পরে ----------
let shown, before;
function openView(page) { shown = page; before = true; $('#flip').click(); $('#view').showModal(); }
$('#flip').onclick = () => {
  before = !before;
  showImage($('#view img'), before ? shown.src : shown.out);
  $('#flip').textContent = before ? 'ঠিক করা ছবি দেখুন' : 'আগের ছবি দেখুন';
};

// ---------- হাতে কোনা ঠিক করা ----------
const dots = [...document.querySelectorAll('#crop i')];
let corners;
function openCrop(page) {
  shown = page;
  corners = page.quad.map(p => [...p]);
  showImage($('#crop img'), page.src);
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
  const full = corners.every((p, i) => p.join() === Scan.FULL[i].join());
  redo(shown, { quad: full ? Scan.FULL : corners });
};
document.querySelectorAll('dialog .close').forEach(b => { b.onclick = () => b.closest('dialog').close(); });

// ---------- PDF download ----------
$('#save').onclick = async () => {
  if (busy) return;
  const list = await Promise.all(pages.map(async ({ out, w, h, longPt }) => {
    const k = longPt / Math.max(w, h);
    return { jpg: new Uint8Array(await out.arrayBuffer()), w, h, pw: w * k, ph: h * k };
  }));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(buildPdf(list));
  a.download = `${fileName} (Scan).pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
$('#clear').onclick = () => {
  if (busy || !confirm('সব page মুছে নতুন করে শুরু করবেন?')) return;
  pages = [];
  $('#pages').replaceChildren();
  say('');
  refresh();
};

// ---------- input ----------
for (const id of ['#files', '#camera']) {
  $(id).onchange = e => { const f = [...e.target.files]; e.target.value = ''; addFiles(f); };
}
addEventListener('dragover', e => { e.preventDefault(); $('#drop').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('#drop').classList.remove('over'); });
addEventListener('drop', e => { e.preventDefault(); $('#drop').classList.remove('over'); addFiles(e.dataTransfer.files); });

if (location.protocol.startsWith('http')) navigator.serviceWorker?.register('sw.js');
