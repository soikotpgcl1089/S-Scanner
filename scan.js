// একটি page ঠিক করার সব ধাপ: auto crop → সোজা করা → কালো কিনারা মোছা → সাদা background ও গাঢ় লেখা।
// global `cv` (lib/opencv.js) লাগে। মূল কাজ Scan.process()।
const Scan = (() => {
  const MAX_LONG = 3000, MIN_LONG = 2200;   // output এর লম্বা দিক (px); A4 এ ৩০০০ px ≈ ২৫৭ DPI
  const FULL = [[0, 0], [1, 0], [1, 1], [0, 1]];

  // OpenCV এর Mat নিজে থেকে memory ছাড়ে না, তাই কাজ শেষে সব একসাথে মুছি
  function scope(fn) {
    const bin = [];
    const own = m => (bin.push(m), m);
    try { return fn(own); } finally { bin.forEach(m => m.delete()); }
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const rect = (own, w, h = w) => own(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(w, h)));

  function shrink(own, src, long) {
    const k = long / Math.max(src.cols, src.rows), dst = own(new cv.Mat());
    cv.resize(src, dst, new cv.Size(Math.round(src.cols * k), Math.round(src.rows * k)), 0, 0, cv.INTER_AREA);
    return dst;
  }

  // ---------- ১. Auto crop: কাগজের চার কোনা (0..1 এককে), কাটার কিছু না থাকলে FULL, না পেলে null ----------
  function detectQuad(src) {
    return scope(own => {
      const box = photoBox(own, src);
      if (!box) return isDigital(own, src) ? FULL : findPaper(src);
      const { x, y, width, height } = box, W = src.cols, H = src.rows;
      const inner = findPaper(own(src.roi(new cv.Rect(x, y, width, height))), true) || FULL;
      return inner.map(([u, v]) => [(x + u * width) / W, (y + v * height) / H]);
    });
  }

  // অর্ধেকের বেশি একদম খাঁটি সাদা হলে সেটা camera র ছবি নয়, computer এ বানানো page; কাটার কিছু নেই
  function isDigital(own, src) {
    const { data: d } = shrink(own, src, 400);
    let white = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] === 765) white++;
    return white > d.length / 8;
  }

  // PDF এর page এ ছবি বসানো থাকলে পাশে একদম সাদা ফাঁকা অংশ থাকে। সেই ছবির চারকোনা জায়গা, না থাকলে null।
  // ছবির ধার বরাবর পুরোটাই সাদা নয়, কিন্তু সাধারণ লেখার page এ ধার বলে কিছু নেই, তাই সেটা কাটা পড়ে না।
  function photoBox(own, src) {
    const img = shrink(own, src, 800), { cols: w, rows: h, data: d } = img;
    const inked = (x, y) => { const i = (y * w + x) * 4; return Math.min(d[i], d[i + 1], d[i + 2]) < 252; };
    const side = (n, m, at) => {               // প্রথম যে সারি সাদা নয় সেটা ছবির ধার হলে তার অবস্থান, না হলে 0
      const full = i => { let c = 0; for (let j = 0; j < m; j++) if (at(i, j)) c++; return c / m; };
      let i = 0;
      while (i < n / 2 && full(i) < 0.02) i++;
      return i < n / 2 && Math.max(full(i), full(i + 1), full(i + 2), full(i + 3)) > 0.5 ? i : 0;
    };
    const l = side(w, h, (i, j) => inked(i, j)), r = side(w, h, (i, j) => inked(w - 1 - i, j));
    const t = side(h, w - l - r, (i, j) => inked(l + j, i)), b = side(h, w - l - r, (i, j) => inked(l + j, h - 1 - i));
    if (Math.max(l, r) < 0.01 * w && Math.max(t, b) < 0.01 * h) return null;
    const k = src.cols / w, in1 = v => (v ? Math.ceil((v + 1) * k) : 0);
    return { x: in1(l), y: in1(t), width: src.cols - in1(l) - in1(r), height: src.rows - in1(t) - in1(b) };
  }

  // strict: ছবিটি আগেই একবার কাটা (PDF এ বসানো), তাই চার পাশেই টেবিল স্পষ্ট দেখা গেলে তবেই আবার কাটা
  function findPaper(src, strict) {
    return scope(own => {
      const img = shrink(own, src, 600), { cols: w, rows: h } = img;
      cv.cvtColor(img, img, cv.COLOR_RGBA2RGB);
      cv.medianBlur(img, img, 7);
      const bright = Uint8Array.from(img.data).sort()[Math.floor(w * h * 3 * 0.97)];
      if (bright < 240) img.convertTo(img, -1, 240 / Math.max(bright, 40), 0);   // অন্ধকার ছবিতেও কিনারা স্পষ্ট হয়
      // লেখা এবং কাপড়/কাঠের নকশা মুছে নেওয়া কপি: এতে শুধু বড় জিনিসের কিনারা থাকে
      const plain = own(new cv.Mat()), wide = own(new cv.Mat());         // ধারে জায়গা বাড়িয়ে, নইলে কাগজ ও ছবির ধারের মাঝের সরু ফাঁকাও মুছে যায়
      cv.copyMakeBorder(img, wide, 16, 16, 16, 16, cv.BORDER_REPLICATE);
      cv.morphologyEx(wide, wide, cv.MORPH_CLOSE, rect(own, 15));
      own(wide.roi(new cv.Rect(16, 16, w, h))).copyTo(plain);
      const gray = own(new cv.Mat()), plainGray = own(new cv.Mat()), hsv = own(new cv.Mat());
      cv.cvtColor(img, gray, cv.COLOR_RGB2GRAY);
      cv.cvtColor(plain, plainGray, cv.COLOR_RGB2GRAY);
      cv.cvtColor(img, hsv, cv.COLOR_RGB2HSV);
      const planes = own(new cv.MatVector());
      cv.split(hsv, planes);
      const sat = own(planes.get(1));

      const masks = [], thin = [], edges = own(cv.Mat.zeros(h, w, cv.CV_8U));
      for (const [from, lo, hi] of [[gray, 20, 60], [plainGray, 10, 30], [gray, 50, 130]]) {
        const t = own(new cv.Mat()), m = own(new cv.Mat());
        cv.Canny(from, t, lo, hi);
        cv.dilate(t, m, rect(own, 5));
        cv.bitwise_or(edges, m, edges);
        thin.push(t);
        masks.push(m);
      }
      for (const [chan, type] of [[gray, cv.THRESH_BINARY], [sat, cv.THRESH_BINARY_INV]]) {
        const m = own(new cv.Mat());
        cv.threshold(chan, m, 0, 255, type | cv.THRESH_OTSU);
        cv.morphologyEx(m, m, cv.MORPH_OPEN, rect(own, 9));
        masks.push(m);
      }

      const px = plain.data.slice(), quads = lineQuads(own, thin.slice(0, 2), edges.data.slice(), px, w, h);      // slice: নতুন Mat বানালে .data অকেজো হতে পারে
      for (const m of masks) {
        const contours = own(new cv.MatVector());
        cv.findContours(m, contours, own(new cv.Mat()), cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
        for (let i = 0; i < contours.size(); i++) {
          const hull = own(new cv.Mat());
          cv.convexHull(own(contours.get(i)), hull);
          const area = cv.contourArea(hull);
          if (area < 0.15 * w * h) continue;
          const quad = fourCorners(own, hull, area);
          if (quad) quads.push([quad, 1]);
        }
      }
      let best = null, bestScore = 0;
      for (const [quad, need] of quads) {
        const area = areaOf(quad) / (w * h);
        if (area < 0.15) continue;
        const score = area * paperEdge(px, w, h, quad, strict || area < 0.4 ? 4 : need, strict) ** 3;
        if (score > bestScore) { bestScore = score; best = quad; }
      }
      if (!best) return null;
      const xs = best.map(p => p[0]), ys = best.map(p => p[1]);
      const nearlyFull = Math.min(...xs) < 0.015 * w && Math.max(...xs) > 0.985 * w &&
                         Math.min(...ys) < 0.015 * h && Math.max(...ys) > 0.985 * h &&
                         cornersNearFrame(best, w, h);
      if (nearlyFull) return FULL;
      // সামান্য ভেতরে কাটি, যাতে কাগজের ধারের রেখা না আসে
      const cx = xs.reduce((a, b) => a + b) / 4, cy = ys.reduce((a, b) => a + b) / 4;
      return best.map(([x, y]) => [(cx + (x - cx) * 0.99) / w, (cy + (y - cy) * 0.99) / h]);
    });
  }

  const cornersNearFrame = (q, w, h) =>
    q.every((p, i) => dist(p, [FULL[i][0] * w, FULL[i][1] * h]) < 0.025 * Math.max(w, h));
  const areaOf = q => Math.abs(q.reduce((s, p, i) => { const z = q[(i + 1) % 4]; return s + p[0] * z[1] - z[0] * p[1]; }, 0)) / 2;
  const median = a => a.sort((x, y) => x - y)[a.length >> 1];

  // a→b রেখার দুই পাশের রং মেলানো। diff: কত আলাদা, lum: n এর উল্টো পাশ কত বেশি উজ্জ্বল।
  // রেখার একদম কাছে (৪ px) মাপি: কাগজের কিনারায় রং হঠাৎ বদলায়, ছায়া বা ছোপে ধীরে।
  function acrossLine(d, w, h, a, b, nx, ny, step) {
    const diff = [], lum = [];
    for (let t = 0.03; t <= 0.97; t += step) {
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      const ox = Math.round(x + nx * 4), oy = Math.round(y + ny * 4), ix = Math.round(x - nx * 4), iy = Math.round(y - ny * 4);
      if (Math.min(ox, oy, ix, iy) < 0 || Math.max(ox, ix) >= w || Math.max(oy, iy) >= h) continue;
      const o = (oy * w + ox) * 3, n = (iy * w + ix) * 3;
      diff.push(Math.max(Math.abs(d[o] - d[n]), Math.abs(d[o + 1] - d[n + 1]), Math.abs(d[o + 2] - d[n + 2])));
      lum.push(d[n] + d[n + 1] + d[n + 2] - d[o] - d[o + 1] - d[o + 2]);
    }
    return { diff, lum };
  }

  // আঙুল, ভাঁজ বা পাশের কাগজে কোনা ঢাকা থাকলে পুরো outline মেলে না। তখন সোজা রেখাগুলো জোড়া দিয়ে চারকোনা বানাই।
  function lineQuads(own, thin, E, px, w, h) {
    const sets = [[], []];
    for (const t of thin) {
      const found = own(new cv.Mat());
      cv.HoughLinesP(t, found, 1, Math.PI / 180, 40, 0.15 * Math.min(w, h), 12);
      for (let i = 0, d = found.data32S; i < found.rows; i++) {
        const [x1, y1, x2, y2] = d.subarray(i * 4, i * 4 + 4), len = Math.hypot(x2 - x1, y2 - y1);
        const { diff } = acrossLine(px, w, h, [x1, y1], [x2, y2], (y2 - y1) / len, (x1 - x2) / len, 0.1);
        if (diff.filter(v => v >= 11).length < 0.2 * diff.length || !diff.length) continue;   // লেখা বা table এর রেখা, দুই পাশ একই
        const flat = Math.abs(x2 - x1) > Math.abs(y2 - y1);
        // শোয়ানো রেখা y = a + s*x, খাড়া রেখা x = a + s*y
        const s = flat ? (y2 - y1) / (x2 - x1) : (x2 - x1) / (y2 - y1), a = flat ? y1 - s * x1 : x1 - s * y1;
        sets[flat ? 0 : 1].push({ a, s, mid: a + s * (flat ? w : h) / 2, len });
      }
    }
    // একই রেখার টুকরাগুলো থেকে সবচেয়ে লম্বাটা; সাথে ছবির নিজের ধার, কারণ কাগজের এক পাশ বাইরে থাকতে পারে
    const [flat, tall] = sets.map((set, i) => {
      const keep = [];
      for (const l of set.sort((p, q) => q.len - p.len)) {
        if (keep.length < 12 && !keep.some(o => Math.abs(o.mid - l.mid) < 5 && Math.abs(o.s - l.s) < 0.03)) keep.push(l);
      }
      const end = (i ? w : h) - 1;
      return [...keep, { a: 0, s: 0, mid: 0 }, { a: end, s: 0, mid: end }].sort((p, q) => p.mid - q.mid);
    });
    const meet = (f, t) => { const y = (f.a + f.s * t.a) / (1 - f.s * t.s); return [t.a + t.s * y, y]; };
    const on = (p, q) => {                     // রেখার কত অংশে সত্যিই কিনারা আছে
      let hit = 0;
      for (let t = 0.02; t < 1; t += 0.04) {
        const x = Math.round(p[0] + (q[0] - p[0]) * t), y = Math.round(p[1] + (q[1] - p[1]) * t);
        if (x < 4 || y < 4 || x > w - 5 || y > h - 5 || E[y * w + x]) hit++;
      }
      return hit / 25;
    };
    const out = [];
    flat.forEach((t, i) => flat.slice(i + 1).forEach(b => tall.forEach((l, j) => tall.slice(j + 1).forEach(r => {
      if (b.mid - t.mid < 0.25 * h || r.mid - l.mid < 0.25 * w) return;
      const q = [meet(t, l), meet(t, r), meet(b, r), meet(b, l)];
      if (q.some(([x, y]) => x < -0.12 * w || y < -0.12 * h || x > (1 + 0.12) * w || y > (1 + 0.12) * h)) return;
      if (q.every((p, n) => on(p, q[(n + 1) % 4]) >= 0.3)) out.push([q, 3]);
    }))));
    return out;
  }

  // hull কে চার কোনায় নামানো; চারকোনা আকৃতি না হলে null
  function fourCorners(own, hull, area) {
    const per = cv.arcLength(hull, true);
    for (let e = 0.01; e <= 0.08; e += 0.01) {
      const ap = own(new cv.Mat());
      cv.approxPolyDP(hull, ap, e * per, true);
      if (ap.rows < 4) return null;
      if (ap.rows > 4) continue;
      if (Math.abs(cv.contourArea(ap) / area - 1) > 0.06) return null;
      const p = [0, 1, 2, 3].map(i => [ap.data32S[i * 2], ap.data32S[i * 2 + 1]]);
      // ক্রম: উপর-বাম, উপর-ডান, নিচ-ডান, নিচ-বাম
      const by = f => p.reduce((a, b) => (f(b) < f(a) ? b : a));
      const q = [by(a => a[0] + a[1]), by(a => a[1] - a[0]), by(a => -a[0] - a[1]), by(a => a[0] - a[1])];
      return new Set(q).size === 4 ? q : null;
    }
    return null;
  }

  // রেখার দুই পাশে রং আলাদা হলে তবেই সেটা কাগজের কিনারা। Page এর ভেতরের table/box এ দুই পাশই সাদা,
  // তাই সেগুলো বাদ পড়ে। need: অন্তত কত পাশ ছবিতে দেখা যেতে হবে। ফল 0 (কাগজ নয়) থেকে 1।
  function paperEdge(d, w, h, q, need, strict) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    let total = 0, seen = 0, weak = 0, dim = 0;
    const fits = [];
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], len = dist(a, b);
      let nx = (b[1] - a[1]) / len, ny = (a[0] - b[0]) / len;
      if (nx * ((a[0] + b[0]) / 2 - cx) + ny * ((a[1] + b[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
      const { diff, lum } = acrossLine(d, w, h, a, b, nx, ny, 0.03);
      if (diff.length < 8) continue;          // এই পাশ ছবির বাইরে চলে গেছে
      const good = diff.filter(v => v >= 11).length / diff.length, c = median(diff);
      if (c < 14) weak++;                   // দুই পাশ একই
      if (median(lum) < -30) dim++;           // ভেতরটাই বেশি অন্ধকার: ছবি বা রঙিন ঘর
      total += Math.min(c, 60) / 60 * good * good;
      fits.push(good);
      seen++;
    }
    if (seen < need || weak > (seen === 4 ? 1 : 0) || dim > Math.max(0, seen - 2) || ((seen < 3 || strict) && !otherOutside(d, w, h, q))) return 0;
    // আসল কিনারা প্রায় পুরোটা জুড়েই স্পষ্ট, রঙের ছোপ বা ভাঁজের ধার ভাঙা ভাঙা। তাই সবচেয়ে দুর্বল দুই পাশ দেখি।
    // একটি পাশ ঢাকা থাকতে পারে, তখন বাকিগুলো জোরালো আর বাইরের রং আলাদা হতে হবে।
    const [one, two = one] = fits.sort((x, y) => x - y);
    if (one + two < 1.5 && !(two > 0.83 && otherOutside(d, w, h, q))) return 0;
    return total / seen * 0.7 ** (4 - seen);
  }

  // এক-দুই পাশ দেখে সিদ্ধান্ত নিলে page এর ভাঁজ বা ভেতরের ছবিকেও কিনারা মনে হতে পারে।
  // তাই বাইরের বাকি অংশের রং কাগজ থেকে আলাদা কি না মেলাই।
  function otherOutside(d, w, h, q) {
    const inside = [[], [], []], outside = [[], [], []];
    for (let y = 5; y < h; y += 12) for (let x = 5; x < w; x += 12) {
      const isIn = q.every((p, i) => { const z = q[(i + 1) % 4]; return (z[0] - p[0]) * (y - p[1]) - (z[1] - p[1]) * (x - p[0]) >= 0; });
      for (let c = 0; c < 3; c++) (isIn ? inside : outside)[c].push(d[(y * w + x) * 3 + c]);
    }
    const med = a => a.sort((x, y) => x - y)[a.length >> 1];
    return outside[0].length < 8 || Math.max(...[0, 1, 2].map(c => Math.abs(med(inside[c]) - med(outside[c])))) > 35;
  }

  // কাত করে তোলা ছবিতে কাগজ লম্বায় বা চওড়ায় ছোট দেখায়। চার কোনার perspective থেকে আসল
  // চওড়া/উচ্চতা বের করা (Zhang ও He, whiteboard scanning)। নিশ্চিত না হলে null।
  function trueRatio(p, W, H) {
    const [a, b, d, c] = p.map(([x, y]) => [x - W / 2, y - H / 2, 1]);
    const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const k2 = dot(cross(a, d), c) / dot(cross(b, d), c), k3 = dot(cross(a, d), b) / dot(cross(c, d), b);
    const n2 = b.map((v, i) => k2 * v - a[i]), n3 = c.map((v, i) => k3 * v - a[i]);
    const f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]), long = Math.max(W, H);
    if (!(f2 > (0.5 * long) ** 2 && f2 < (3 * long) ** 2)) return null;    // অবাস্তব camera
    const len = n => Math.sqrt((n[0] ** 2 + n[1] ** 2) / f2 + n[2] ** 2);
    return len(n2) / len(n3);
  }

  // ---------- ২. কোনা ধরে সোজা আয়তক্ষেত্র বানানো (rot: ঘড়ির কাঁটার দিকে 90° এর গুণিতক) ----------
  function flatten(own, src, quad, rot) {
    let p = quad.map(([x, y]) => [x * src.cols, y * src.rows]);
    p = p.map((_, i) => p[(i + 4 - rot) % 4]);
    let w = Math.max(dist(p[0], p[1]), dist(p[3], p[2])), h = Math.max(dist(p[1], p[2]), dist(p[0], p[3]));
    if (quad !== FULL) {
      let r = trueRatio(p, src.cols, src.rows) || w / h;
      for (const a4 of [Math.SQRT2, Math.SQRT1_2]) if (Math.abs(r / a4 - 1) < 0.06) r = a4;   // A4 এর কাছাকাছি হলে ঠিক A4
      w / h > r ? (h = w / r) : (w = h * r);
    }
    const k = clamp(Math.max(w, h), MIN_LONG, MAX_LONG) / Math.max(w, h);
    w = Math.round(w * k); h = Math.round(h * k);
    const from = own(cv.matFromArray(4, 1, cv.CV_32FC2, p.flat()));
    const to = own(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]));
    const out = own(new cv.Mat());
    if (quad === FULL && !rot) {              // কাটা বা ঘোরানোর কিছু নেই, দ্রুত পথ
      cv.cvtColor(src, out, cv.COLOR_RGBA2RGB);
      if (w !== src.cols || h !== src.rows) cv.resize(out, out, new cv.Size(w, h), 0, 0, cv.INTER_CUBIC);
      return out;
    }
    cv.warpPerspective(src, out, own(cv.getPerspectiveTransform(from, to)), new cv.Size(w, h),
      cv.INTER_CUBIC, cv.BORDER_REPLICATE);
    cv.cvtColor(out, out, cv.COLOR_RGBA2RGB);
    return out;
  }

  // ---------- ৩. কাগজের রং বের করে ছায়া/হলদে ভাব তোলা, সাথে কালো কিনারা ও ছবির জায়গা চেনা ----------
  function normalise(own, page) {
    const small = shrink(own, page, 500), { cols: w, rows: h } = small, n = w * h;
    cv.medianBlur(small, small, 3);            // রঙিন কাগজের দানা যেন কাগজের রং বদলে না দেয়
    const near = own(new cv.Mat()), wide = own(new cv.Mat());
    cv.morphologyEx(small, near, cv.MORPH_CLOSE, rect(own, 21));   // লেখা মুছে শুধু কাগজ
    cv.morphologyEx(small, wide, cv.MORPH_CLOSE, rect(own, 91));   // বড় ছবি/রঙিন অংশও মুছে শুধু কাগজ
    cv.blur(wide, wide, new cv.Size(45, 45));

    // কালো কিনারা: পাতার ধার ছোঁয়া মোটা কালো অংশ (চিকন table রেখা বাদ)
    const g = own(new cv.Mat());
    cv.cvtColor(small, g, cv.COLOR_RGB2GRAY);
    const paper = Uint8Array.from(g.data).sort()[Math.floor(n * 0.7)];
    const dark = own(new cv.Mat());
    cv.threshold(g, dark, paper * 0.5, 255, cv.THRESH_BINARY_INV);
    cv.copyMakeBorder(dark, dark, 4, 4, 4, 4, cv.BORDER_REPLICATE);
    cv.morphologyEx(dark, dark, cv.MORPH_OPEN, rect(own, 4));
    const inner = own(dark.roi(new cv.Rect(4, 4, w, h)).clone());
    const labels = own(new cv.Mat());
    cv.connectedComponents(inner, labels);
    const edge = own(cv.Mat.zeros(h, w, cv.CV_8U)), L = labels.data32S, touch = new Set();
    for (let x = 0; x < w; x++) { touch.add(L[x]); touch.add(L[n - w + x]); }
    for (let y = 0; y < h; y++) { touch.add(L[y * w]); touch.add(L[y * w + w - 1]); }
    touch.delete(0);
    const band = 0.15 * Math.min(w, h), E = edge.data;
    for (let i = 0; i < n; i++) {
      const x = i % w, y = (i / w) | 0;
      if (touch.has(L[i]) && Math.min(x, y, w - 1 - x, h - 1 - y) < band) E[i] = 255;
    }
    cv.dilate(edge, edge, rect(own, 7));

    // ছবি, logo, রঙিন ঘর: কাগজের তুলনায় খুব গাঢ় বা আলাদা রঙের বড় জায়গা। এগুলো সাদা করা যাবে না।
    const photo = own(cv.Mat.zeros(h, w, cv.CV_8U)), grey = own(cv.Mat.zeros(h, w, cv.CV_8U));
    for (let i = 0, a = near.data, b = wide.data, e = edge.data, p = photo.data, q = grey.data; i < n; i++) {
      if (e[i]) continue;
      const r = a[i * 3] / b[i * 3], gg = a[i * 3 + 1] / b[i * 3 + 1], bl = a[i * 3 + 2] / b[i * 3 + 2];
      if (Math.max(r, gg, bl) < 0.45 || Math.max(r, gg, bl) - Math.min(r, gg, bl) > 0.13) p[i] = 255;
      if (Math.max(r, gg, bl) < 0.88) q[i] = 255;
    }
    cv.morphologyEx(photo, photo, cv.MORPH_CLOSE, rect(own, 9));
    const blobs = own(new cv.MatVector()), greyBlobs = own(new cv.MatVector());
    cv.findContours(photo, blobs, own(new cv.Mat()), cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    cv.findContours(grey, greyBlobs, own(new cv.Mat()), cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    photo.setTo(new cv.Scalar(0));
    // ছবি/logo র ধার তীক্ষ্ণ, ভেতরে গাঢ় অংশ থাকে বা জায়গাটা পুরো চারকোনা। ছায়া, চায়ের দাগ ও রঙের ছোপ এমন হয় না।
    const flat = own(new cv.Mat()), slope = own(new cv.Mat());
    cv.cvtColor(near, flat, cv.COLOR_RGB2GRAY);
    cv.morphologyEx(flat, slope, cv.MORPH_GRADIENT, rect(own, 3));
    const isPhoto = (list, i, area, box) => {
      const inside = own(cv.Mat.zeros(h, w, cv.CV_8U)), ring = own(new cv.Mat());
      cv.drawContours(inside, list, i, new cv.Scalar(255), -1);
      cv.morphologyEx(inside, ring, cv.MORPH_GRADIENT, rect(own, 5));
      let all = 0, dark = 0;
      for (let j = 0, m = inside.data, f = flat.data; j < n; j++) if (m[j]) { all++; if (f[j] < paper * 0.55) dark++; }
      return cv.mean(slope, ring)[0] > 0.1 * paper && (dark > 0.08 * all || area > 0.9 * box);
    };
    const keep = (list, minArea, minFill, inside) => {
      for (let i = 0; i < list.size(); i++) {
        const c = own(list.get(i)), area = cv.contourArea(c), { x, y, width, height } = cv.boundingRect(c);
        if (area < minArea * n || area < minFill * width * height) continue;
        if (inside && (x < 3 || y < 3 || x + width > w - 3 || y + height > h - 3)) continue;
        // ধার ছোঁয়া সরু জিনিস ছবি নয়, পাতার ধারের ময়লা (সুতা, ক্লিপ, পাশের কাগজ)
        if ((x < 3 || x + width > w - 3) && width < 0.09 * h || (y < 3 || y + height > h - 3) && height < 0.09 * h && width < 0.5 * w) continue;
        if (!isPhoto(list, i, area, width * height)) continue;
        cv.rectangle(photo, new cv.Point(x - 2, y - 2), new cv.Point(x + width + 1, y + height + 1), new cv.Scalar(255), -1);
      }
    };
    keep(blobs, 0.002, 0.5, false);
    keep(greyBlobs, 0.006, 0.8, true);        // হালকা সাদা-কালো ছবি: চারকোনা ও page এর ভেতরে; ছায়া এমন হয় না

    // যেসব জায়গায় কাগজ দেখা যায় না, সেখানে পাশের কাগজের রং দিয়ে ভরাট
    const hole = own(new cv.Mat()), bg = own(new cv.Mat());
    cv.bitwise_or(edge, photo, hole);
    cv.inpaint(near, hole, bg, 3, cv.INPAINT_TELEA);
    cv.medianBlur(bg, bg, 5);
    cv.GaussianBlur(bg, bg, new cv.Size(0, 0), 1.2);

    const full = page.size();
    cv.resize(bg, bg, full, 0, 0, cv.INTER_LINEAR);
    cv.resize(edge, edge, full, 0, 0, cv.INTER_NEAREST);
    cv.resize(photo, photo, full, 0, 0, cv.INTER_NEAREST);
    // lum: কাগজের তুলনায় কত উজ্জ্বল (কাগজ = 255)। নীল বা গোলাপি কাগজেও কালি চিনতে এটাই নির্ভরযোগ্য,
    // কারণ এক একটা রঙে দানা অনেক বেশি থাকে।
    const lum = own(new cv.Mat()), base = own(new cv.Mat());
    cv.cvtColor(page, lum, cv.COLOR_RGB2GRAY);
    cv.cvtColor(bg, base, cv.COLOR_RGB2GRAY);
    cv.divide(lum, base, lum, 255);
    cv.divide(page, bg, page, 255);
    const rgb = own(new cv.MatVector());      // রঙিন সিল উজ্জ্বলতায় ফ্যাকাশে, কিন্তু সবুজ অংশে স্পষ্ট; দুটোর গাঢ়টা নিই
    cv.split(page, rgb);
    cv.min(lum, own(rgb.get(1)), lum);
    page.setTo(new cv.Scalar(255, 255, 255), edge);
    lum.setTo(new cv.Scalar(255), edge);
    return { photo, lum, edge };
  }

  // ---------- ৪. লেখার লাইন দেখে কত ডিগ্রি কাত তা বের করা ----------
  function skewAngle(page) {
    return scope(own => {
      const g = shrink(own, page, 1000), xs = [], ys = [];
      const { cols: w, rows: h, data } = g;
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
        if (data[i] < 170) { xs.push(x - w / 2); ys.push(y - h / 2); }
      }
      if (xs.length < 400) return 0;
      // ঠিক কোণে লেখার লাইনগুলো সবচেয়ে স্পষ্ট আলাদা হয় (শোয়ানো page এর জন্য কলামও দেখি)
      const size = Math.ceil(Math.hypot(w, h)) + 4, mid = size / 2;
      const score = deg => {
        const s = Math.sin(deg * Math.PI / 180), c = Math.cos(deg * Math.PI / 180);
        const rows = new Float64Array(size), cols = new Float64Array(size);
        for (let i = 0; i < xs.length; i++) {
          rows[(ys[i] * c - xs[i] * s + mid) | 0]++;
          cols[(xs[i] * c + ys[i] * s + mid) | 0]++;
        }
        const sharp = a => a.reduce((t, v, i) => t + (i ? (v - a[i - 1]) ** 2 : 0), 0);
        return Math.max(sharp(rows), sharp(cols));
      };
      const zero = score(0);
      let best = 0, top = zero;
      const look = (from, to, step) => {
        for (let d = from; d <= to + 1e-9; d += step) { const v = score(d); if (v > top) { top = v; best = d; } }
      };
      look(-12, 12, 0.5);
      look(best - 0.5, best + 0.5, 0.05);
      return top > zero * 1.05 && Math.abs(best) >= 0.1 ? best : 0;
    });
  }

  function rotate(m, deg, border) {
    const M = cv.getRotationMatrix2D(new cv.Point(m.cols / 2, m.rows / 2), deg, 1);
    cv.warpAffine(m, m, M, m.size(), cv.INTER_CUBIC, cv.BORDER_CONSTANT, border);
    M.delete();
  }

  // ---------- ৫. Magic: কাগজ একদম সাদা, লেখা গাঢ় ও ধারালো, কলম/সিলের রং ঠিক ----------
  const DARK = 40, PALE = 140, WHITE = 222;   // কালি এর মধ্যে যত ফ্যাকাশে, তত বেশি গাঢ় করা হয়
  const curve = (v, black) => 255 * clamp((v - black) / (WHITE - black), 0, 1) ** 1.15;
  const INK = new Uint8Array((PALE + 1) * 256).map((_, i) => curve(i & 255, i >> 8));
  const COLOUR = new Uint8Array(256).map((_, v) => curve(v, 15));

  function magic(own, page, lum, photo, ink) {
    const w = page.cols, h = page.rows, n = w * h, tile = Math.round(Math.max(w, h) / 60);
    const soft = own(new cv.Mat()), sharp = own(new cv.Mat());
    cv.blur(lum, soft, new cv.Size(5, 5));    // GaussianBlur এর চেয়ে ৭ গুণ দ্রুত, ফল প্রায় একই
    cv.addWeighted(lum, 1.7, soft, -0.7, 0, sharp);
    cv.blur(page, page, new cv.Size(3, 3));   // রঙের দানা কমে; ধার আসে sharp থেকে

    // প্রতি ঘরে (প্রায় ৫ মিমি) কালি কতটা গাঢ় তা মাপা, যাতে একই page এর ফ্যাকাশে লেখাও স্পষ্ট হয়
    const gw = Math.ceil(w / tile), gh = Math.ceil(h / tile);
    const level = own(new cv.Mat(gh, gw, cv.CV_8U, new cv.Scalar(255)));
    let on = ink.data;
    const l = soft.data, cell = level.data;   // .data প্রতিবার নতুন view বানায়, তাই loop এর বাইরে
    for (let y = 0, i = 0; y < h; y++) for (let t = ((y / tile) | 0) * gw, x = 0; x < w; t++) {
      let low = cell[t];
      for (const end = Math.min(x + tile, w); x < end; x++, i++) if (on[i] && l[i] < low) low = l[i];
      cell[t] = low;
    }
    const inked = Array.from(cell).filter(v => v < 190).sort((a, b) => a - b);
    const usual = inked.length ? inked[inked.length >> 1] : DARK;
    cell.forEach((v, t) => { cell[t] = clamp(v < 190 ? v : usual, DARK, PALE); });
    cv.resize(level, level, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR);

    const s = sharp.data, d = page.data, ph = photo.data, k = level.data;
    on = ink.data;
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      if (ph[i]) continue;                    // ছবির জায়গায় শুধু আলো ঠিক, contrast নয়
      if (!on[i] || s[i] >= WHITE) { d[j] = d[j + 1] = d[j + 2] = 255; continue; }   // কাগজ
      const r = d[j], g = d[j + 1], b = d[j + 2], v = INK[(k[i] << 8) + s[i]];
      const c = clamp((Math.max(r, g, b) - Math.min(r, g, b) - 35) / 40, 0, 1) * clamp((200 - s[i]) / 50, 0, 1);
      d[j] = v + (COLOUR[r] - v) * c;
      d[j + 1] = v + (COLOUR[g] - v) * c;
      d[j + 2] = v + (COLOUR[b] - v) * c;
    }
  }

  // Punch এর ছিদ্র: ধারের কাছে ৩.৫-৯ মিমি এর নিরেট গোল জায়গা। কাছাকাছি একই রকম কয়েকটি থাকলে ভরাট করা গোল ঘর, তাই থাকবে।
  function punchHoles(own, ink, mm) {
    const w = ink.cols, h = ink.rows, out = own(cv.Mat.zeros(h, w, cv.CV_8U)), solid = own(new cv.Mat()), S = own(new cv.Mat()), found = [];
    cv.morphologyEx(ink, solid, cv.MORPH_OPEN, rect(own, Math.round(2.2 * mm) | 1));   // অক্ষর আর রেখা মুছে শুধু মোটা জায়গা থাকে
    const count = cv.connectedComponentsWithStats(ink, own(new cv.Mat()), S, own(new cv.Mat()));
    for (let c = 1; c < count; c++) {
      const [x, y, cw, ch, area] = S.intPtr(c), big = Math.max(cw, ch), p = [x + cw / 2, y + ch / 2];
      const side = Math.min(p[0], p[1], w - p[0], h - p[1]);
      if (big > 3.5 * mm && big < 9 * mm && Math.min(cw, ch) > 0.65 * big && area > 0.6 * cw * ch && side < 28 * mm &&
        solid.ucharPtr(p[1] | 0, p[0] | 0)[0]) found.push({ p, big });
    }
    for (const { p, big } of found) {
      if (found.filter(o => dist(o.p, p) < 40 * mm).length < 3) cv.circle(out, new cv.Point(p[0], p[1]), Math.round(big / 2 + 1.3 * mm), new cv.Scalar(255), -1);
    }
    return out;
  }

  // ---------- ৬. কোনটা লেখা আর কোনটা দাগ ----------
  // কালির প্রতিটি আলাদা টুকরা দেখে ঠিক করা হয় রাখব কি না। বাদ যায়: আবছা দাগ (উল্টো পিঠের লেখা, চায়ের দাগ, ভাঁজ),
  // নিরেট গোল ফোঁটা (কালি, punch এর ছিদ্র), একা থাকা ছোট বিন্দু আর পাতার ধারের ময়লা।
  // ফল: যেখানে লেখা আছে সেখানে 255।
  function inkOnly(own, page, lum, photo, edge) {
    const w = lum.cols, h = lum.rows, n = w * h, mm = Math.max(w, h) / 297, odd = v => Math.round(v * mm) | 1;
    const soft = own(new cv.Mat()), hat = own(new cv.Mat()), ink = own(new cv.Mat()), core = own(new cv.Mat());
    const slope = own(new cv.Mat()), dip = own(new cv.Mat());
    cv.blur(lum, soft, new cv.Size(3, 3));
    cv.morphologyEx(soft, hat, cv.MORPH_BLACKHAT, rect(own, odd(2.2)));      // আশেপাশের তুলনায় কত গাঢ়; চওড়া ছায়ায় এটা প্রায় শূন্য
    cv.morphologyEx(soft, slope, cv.MORPH_GRADIENT, rect(own, 3));
    cv.dilate(slope, slope, rect(own, odd(0.9)));                            // কাছাকাছি ধার কত তীক্ষ্ণ
    cv.erode(soft, dip, rect(own, odd(0.9)));                                // কাছাকাছি সবচেয়ে গাঢ় কত
    cv.threshold(soft, ink, 205, 255, cv.THRESH_BINARY_INV);
    ink.setTo(new cv.Scalar(0), photo);
    ink.setTo(new cv.Scalar(0), punchHoles(own, ink, mm));

    // এই page এর লেখা সাধারণত কতটা গাঢ়; তার তুলনায় অনেক আবছা হলে সেটা দাগ
    // নতুন Mat বানালে memory সরে গিয়ে আগে নেওয়া .data অকেজো হতে পারে, তাই প্রতি ধাপে নতুন করে নিই
    const seen = new Uint32Array(256);
    ink.copyTo(core);
    let l = soft.data, on = ink.data, f = hat.data;
    let sum = 0, usual = 0;
    for (let i = 0; i < n; i++) if (f[i] < 40 && l[i] > 90) on[i] = 0;
    for (let i = 0; i < n; i++) if (on[i] && l[i] < 150) { seen[l[i]]++; sum++; }
    for (let part = 0; usual < 150 && (part += seen[usual]) < sum * 0.3;) usual++;
    const pale = usual + 0.58 * (255 - usual), faint = usual + 0.38 * (255 - usual);

    // কালির ধার তীক্ষ্ণ, ভাঁজের ছায়ার ধার নরম। ঝাপসা ছবিতে লেখাও নরম হয়, তাই এই page এর গাঢ় লেখার ধারের সাথে তুলনা।
    const g = slope.data, low0 = dip.data, crisp = new Uint32Array(101);
    let count0 = 0, typical = 0;
    for (let i = 0; i < n; i++) if (on[i] && low0[i] < usual + 15) { crisp[Math.min(100, 100 * g[i] / (255 - low0[i]) | 0)]++; count0++; }
    for (let part = 0; typical < 100 && (part += crisp[typical]) < count0 / 2;) typical++;
    const blurred = 0.75 * typical / 100;

    // কুঁচকানো কাগজের ছায়া চওড়া ও ঝাপসা, তাই গাঢ় রেখার কাছাকাছি (০.৬ মিমি) অংশটুকুই শুধু কালি
    for (let i = 0, c = core.data; i < n; i++) {
      if (!on[i] || l[i] > pale + 12 || (f[i] < 45 && l[i] > 90) || (low0[i] > usual + 25 && g[i] < blurred * (255 - low0[i]))) c[i] = 0;
    }
    cv.dilate(core, core, rect(own, odd(1.2)));
    cv.bitwise_and(ink, core, ink);

    const labels = own(new cv.Mat()), stats = own(new cv.Mat()), deep = own(new cv.Mat());
    cv.distanceTransform(ink, deep, cv.DIST_L2, 3);
    const count = cv.connectedComponentsWithStats(ink, labels, stats, own(new cv.Mat()));
    let L = labels.data32S;
    const S = stats.data32S.slice(), r = deep.data32F;
    l = soft.data;
    const low = new Uint8Array(count).fill(255), wide = new Float32Array(count), first = new Int32Array(count).fill(-1), at = new Int32Array(count), d = page.data;
    for (let i = 0; i < n; i++) {
      const c = L[i];
      if (!c) continue;
      if (first[c] < 0) first[c] = i;
      if (l[i] < low[c]) { low[c] = l[i]; at[c] = i * 3; }
      if (r[i] > wide[c]) wide[c] = r[i];
    }
    const drop = new Uint8Array(count), bits = [];
    for (let c = 1; c < count; c++) {
      const [x, y, cw, ch, area] = S.subarray(c * 5, c * 5 + 5);
      const [red, green, blue] = d.subarray(at[c], at[c] + 3);
      bits.push({ c, x: x + cw / 2, y: y + ch / 2, cw, ch, area, r: wide[c], low: low[c],
        // সিল বা রঙিন কলমের কালি: বেগুনি/গোলাপিতে সবুজ সবচেয়ে কম, নীলে নীল সবচেয়ে বেশি। ছায়া আর উল্টো পিঠের লেখায় এমন হয় না।
        seal: green + 40 < Math.min(red, blue) || Math.max(red, green) + 35 < blue });
    }
    // আবছা কি না: নিজের সাথে একই লাইনের পাশের অক্ষরগুলোও দেখি। তাতে সিলের ফ্যাকাশে অক্ষর থাকে,
    // আর উল্টো পিঠের লেখার একটু গাঢ় টুকরাও যায়।
    const words = bits.filter(b => Math.max(b.cw, b.ch) < 25 * mm).sort((a, b) => a.y - b.y);
    for (let i = 0, from = 0; i < words.length; i++) {
      const b = words[i];
      let area = 0, dark = 0, seal = 0, same = 0, size = 0, sign = false;
      while (words[from].y < b.y - 3.5 * mm) from++;
      for (let j = from; j < words.length && words[j].y < b.y + 3.5 * mm; j++) {
        const o = words[j];
        if (Math.abs(o.x - b.x) < 9 * mm + o.cw / 2) {
          area += o.area; dark += o.area * o.low; seal += o.seal * o.area;
          const dx = Math.abs(o.x - b.x) - (o.cw + b.cw) / 2, dy = Math.abs(o.y - b.y) - (o.ch + b.ch) / 2;
          if (o.low < usual + 30 && Math.max(o.cw, o.ch) > 1.2 * mm && Math.max(dx, dy) < 1.6 * mm && Math.min(dx, dy) < 0) sign = true;
          if (Math.abs(o.low - b.low) < 40) { same += o.area; size += o.area * Math.max(o.cw, o.ch); }
        }
      }
      // একই গাঢ়তার পাশের টুকরাগুলো গড়ে ছোট হলে সেটা উল্টো পিঠের ভাঙা লেখা, তাই কড়া। অক্ষরের মাপের হলে
      // (পেন্সিল, ফ্যাকাশে কলম) বা সিল হলে ঢিলা, যাতে লেখা না হারায়।
      const mix = (b.low + 2 * dark / area) / 3, broken = seal < 0.3 * area && size / same < 2.9 * mm &&
        !(sign && Math.max(b.cw, b.ch) < 1.8 * mm);      // গাঢ় অক্ষরের গায়ে লাগা দশমিক, "-", ":"
      if (broken ? Math.max(mix, b.low) > faint : mix > pale) drop[b.c] = 1;
    }

    // একসাথে থাকা টুকরার দল (২.৩ মিমি এর মধ্যে), সাথে আগেই চেনা কালো কিনারা
    const left = own(new cv.Mat()), fat = own(new cv.Mat()), k = odd(2.3);
    ink.copyTo(left);
    L = labels.data32S;
    for (let i = 0, m = left.data; i < n; i++) if (m[i] && drop[L[i]]) m[i] = 0;
    cv.bitwise_or(left, edge, left);
    cv.dilate(left, fat, rect(own, k));
    const groups = own(new cv.Mat()), size = own(new cv.Mat());
    const total = cv.connectedComponentsWithStats(fat, groups, size, own(new cv.Mat())), G = groups.data32S, Z = size.data32S;
    L = labels.data32S;
    on = ink.data;
    const members = new Uint32Array(total);
    for (const b of bits) if (!drop[b.c]) members[b.g = G[first[b.c]]]++;
    const round = bits.filter(b => b.g && b.area < 1.7 * Math.PI * b.r ** 2 && Math.max(b.cw, b.ch) < 2 * Math.min(b.cw, b.ch));
    const tables = bits.filter(b => b.cw > 30 * mm && b.ch > 15 * mm && b.area < 0.25 * b.cw * b.ch);
    // কোনার কাছে একা, সোজা, কোনাকুনি রেখা: staple pin বা ওপরে পড়ে থাকা আরেক কাগজের ধার
    const cornerLine = b => {
      const { x, y, cw, ch } = b, at = 28 * mm;
      if (Math.min(cw, ch) < 1.5 * mm || Math.max(cw, ch) > 3 * Math.min(cw, ch) || Math.min(x, w - x) > at || Math.min(y, h - y) > at) return false;
      let xy = 0, xx = 0, yy = 0;
      for (let j = Math.round(y - ch / 2); j < y + ch / 2; j++) for (let i = Math.round(x - cw / 2); i < x + cw / 2; i++) {
        if (L[j * w + i] === b.c) { xx += (i - x) ** 2; yy += (j - y) ** 2; xy += (i - x) * (j - y); }
      }
      return Math.abs(xy) > 0.96 * Math.sqrt(xx * yy);
    };
    const lines = new Uint32Array(total);
    for (const b of bits) if (b.g && (b.line = cornerLine(b))) lines[b.g]++;
    for (const b of bits) {
      if (!b.g) continue;
      const [x, y, gw, gh] = Z.subarray(b.g * 5, b.g * 5 + 4), big = Math.max(gw, gh) - k;
      // ধারের ময়লা: ধার থেকে শুরু, কিন্তু বেশি ভেতরে ঢোকেনি (টুকরা নিজে, অথবা তার পুরো দল)।
      // কয়েকটি টুকরার দল পাতার নম্বরও হতে পারে, তাই তখন আরও ধারে থাকলেই কেবল ময়লা
      const dirty = (x, y, cw, ch) => Math.min(x, y, w - x - cw, h - y - ch) < (members[b.g] < 3 ? 2.5 : 1.5) * mm && Math.min(x + cw, y + ch, w - x, h - y) < 14 * mm;
      // একা ছোট বিন্দুর মাপ (০.৭ মিমি) ইচ্ছা করেই ছোট, যাতে ":" এর মতো চিহ্ন মুছে না যায়। টেবিলের ঘরের "-" আরও ছোট হতে পারে।
      b.dash = b.low < faint && Math.max(b.cw, b.ch) > 1.15 * Math.min(b.cw, b.ch) && tables.some(t => Math.abs(b.x - t.x) < t.cw / 2 && Math.abs(b.y - t.y) < t.ch / 2);
      if (big < (b.dash ? 0.4 : 0.7) * mm || (b.line && lines[b.g] * 2 >= members[b.g]) || dirty(b.x - b.cw / 2, b.y - b.ch / 2, b.cw, b.ch) || dirty(x + k / 2, y + k / 2, gw - k, gh - k)) drop[b.c] = 1;
    }
    // নিরেট ফোঁটা: একা থাকলে, অথবা অক্ষরের তুলনায় অনেক মোটা হলে। একই মাপের অন্তত ৩টি এক লাইনে থাকলে
    // সেগুলো bullet বা ভরাট করা গোল ঘর, তাই থাকবে।
    for (const b of round) {
      const like = bits.filter(o => Math.abs(o.cw / b.cw - 1) < 0.25 && Math.abs(o.ch / b.ch - 1) < 0.25 &&
        (Math.abs(o.x - b.x) < mm || Math.abs(o.y - b.y) < mm) && dist([o.x, o.y], [b.x, b.y]) < 40 * mm);
      if (!(b.dash && Math.max(b.cw, b.ch) < mm) && (members[b.g] === 1 || b.r > 1.4 * mm) && b.r < 5 * mm && like.length < 3) drop[b.c] = 1;
    }

    for (let y = 0, i = 0, m = Math.round(1.2 * mm); y < h; y++) for (let x = 0; x < w; x++, i++) {
      if (on[i] && (drop[L[i]] || x < m || y < m || x >= w - m || y >= h - m)) on[i] = 0;
    }
    cv.dilate(ink, ink, rect(own, 3));        // অক্ষরের মসৃণ ধার যেন কাটা না পড়ে
    return ink;
  }

  // image: ImageData। quad: চার কোনা (না দিলে নিজে খুঁজবে)। ফল: { image, quad, found }; found = কাগজের কিনারা পাওয়া গেছে কি না
  function process(image, quad, rot = 0) {
    return scope(own => {
      const src = own(cv.matFromImageData(image));
      const found = quad || detectQuad(src);
      quad = found || FULL;
      const page = flatten(own, src, quad, rot);
      const { photo, lum, edge } = normalise(own, page);
      const deg = skewAngle(lum);
      if (deg) {
        rotate(page, deg, new cv.Scalar(255, 255, 255));
        rotate(lum, deg, new cv.Scalar(255));
        rotate(photo, deg, new cv.Scalar(0));
        rotate(edge, deg, new cv.Scalar(0));
      }
      magic(own, page, lum, photo, inkOnly(own, page, lum, photo, edge));
      const rgba = own(new cv.Mat());
      cv.cvtColor(page, rgba, cv.COLOR_RGB2RGBA);
      return { image: new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows), quad, found: !!found, deg };
    });
  }

  // শুধু কাগজের চার কোনা খোঁজা (live camera র সবুজ দাগের জন্য)
  const detect = image => scope(own => {
    const quad = detectQuad(own(cv.matFromImageData(image)));
    return quad === FULL ? null : quad;
  });

  // শুধু কাটা ও সোজা করা, রং যেমন আছে তেমন (ID Card এর জন্য)
  function crop(image, quad, rot = 0) {
    return scope(own => {
      const src = own(cv.matFromImageData(image)), rgba = own(new cv.Mat());
      const found = quad || detectQuad(src);
      quad = found || FULL;
      cv.cvtColor(flatten(own, src, quad, rot), rgba, cv.COLOR_RGB2RGBA);
      return { image: new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows), quad, found: !!found };
    });
  }

  return { process, detect, crop, FULL };
})();
