// একটি page ঠিক করার সব ধাপ: auto crop → সোজা করা → কালো কিনারা মোছা → সাদা background ও গাঢ় লেখা।
// global `cv` (lib/opencv.js) লাগে। বাইরে থেকে শুধু Scan.process() ব্যবহার হয়।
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

  // ---------- ১. Auto crop: কাগজের চার কোনা (0..1 এককে), না পেলে null ----------
  function detectQuad(src) {
    return scope(own => {
      const img = shrink(own, src, 600), { cols: w, rows: h } = img;
      cv.cvtColor(img, img, cv.COLOR_RGBA2RGB);
      cv.medianBlur(img, img, 7);
      const gray = own(new cv.Mat()), hsv = own(new cv.Mat());
      cv.cvtColor(img, gray, cv.COLOR_RGB2GRAY);
      cv.cvtColor(img, hsv, cv.COLOR_RGB2HSV);
      const planes = own(new cv.MatVector());
      cv.split(hsv, planes);
      const sat = own(planes.get(1));

      const masks = [];
      for (const [lo, hi] of [[20, 60], [50, 130]]) {
        const m = own(new cv.Mat());
        cv.Canny(gray, m, lo, hi);
        cv.dilate(m, m, rect(own, 5));
        masks.push(m);
      }
      for (const [chan, type] of [[gray, cv.THRESH_BINARY], [sat, cv.THRESH_BINARY_INV]]) {
        const m = own(new cv.Mat());
        cv.threshold(chan, m, 0, 255, type | cv.THRESH_OTSU);
        cv.morphologyEx(m, m, cv.MORPH_OPEN, rect(own, 9));
        masks.push(m);
      }

      let best = null, bestScore = 0;
      for (const m of masks) {
        const contours = own(new cv.MatVector());
        cv.findContours(m, contours, own(new cv.Mat()), cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
        for (let i = 0; i < contours.size(); i++) {
          const hull = own(new cv.Mat());
          cv.convexHull(own(contours.get(i)), hull);
          const area = cv.contourArea(hull);
          if (area < 0.1 * w * h) continue;
          const quad = fourCorners(own, hull, area);
          if (!quad) continue;
          const score = area * paperEdge(img.data, w, h, quad);
          if (score > bestScore) { bestScore = score; best = quad; }
        }
      }
      if (!best) return null;
      const xs = best.map(p => p[0]), ys = best.map(p => p[1]);
      const nearlyFull = Math.min(...xs) < 0.015 * w && Math.max(...xs) > 0.985 * w &&
                         Math.min(...ys) < 0.015 * h && Math.max(...ys) > 0.985 * h &&
                         cornersNearFrame(best, w, h);
      if (nearlyFull) return null;
      // সামান্য ভেতরে কাটি, যাতে কাগজের ধারের রেখা না আসে
      const cx = xs.reduce((a, b) => a + b) / 4, cy = ys.reduce((a, b) => a + b) / 4;
      return best.map(([x, y]) => [clamp((cx + (x - cx) * 0.99) / w, 0, 1), clamp((cy + (y - cy) * 0.99) / h, 0, 1)]);
    });
  }

  const cornersNearFrame = (q, w, h) =>
    q.every((p, i) => dist(p, [FULL[i][0] * w, FULL[i][1] * h]) < 0.025 * Math.max(w, h));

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
  // তাই সেগুলো বাদ পড়ে। ফল 0 (কিনারা নয়) থেকে 1।
  function paperEdge(d, w, h, q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const med = a => a.sort((x, y) => x - y)[a.length >> 1];
    let total = 0, seen = 0, weak = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], len = dist(a, b);
      let nx = (b[1] - a[1]) / len, ny = (a[0] - b[0]) / len;
      if (nx * ((a[0] + b[0]) / 2 - cx) + ny * ((a[1] + b[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
      const diff = [], lum = [];
      for (let t = 0.08; t <= 0.92; t += 0.03) {
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        const at = s => {
          const px = Math.round(x + nx * s), py = Math.round(y + ny * s);
          return px < 0 || py < 0 || px >= w || py >= h ? -1 : (py * w + px) * 3;
        };
        const o = at(8), n = at(-8);
        if (o < 0 || n < 0) continue;
        diff.push(Math.max(Math.abs(d[o] - d[n]), Math.abs(d[o + 1] - d[n + 1]), Math.abs(d[o + 2] - d[n + 2])));
        lum.push(d[n] + d[n + 1] + d[n + 2] - d[o] - d[o + 1] - d[o + 2]);
      }
      if (diff.length < 8) continue;          // এই পাশ ছবির বাইরে চলে গেছে
      const c = med(diff);
      if (c < 18 || med(lum) < -30) weak++;   // দুই পাশ একই, অথবা ভেতরটাই বেশি অন্ধকার
      total += Math.min(c, 60) / 60;
      seen++;
    }
    return seen === 0 || weak > (seen === 4 ? 1 : 0) ? 0 : total / seen;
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
    const L = labels.data32S, touch = new Set();
    for (let x = 0; x < w; x++) { touch.add(L[x]); touch.add(L[n - w + x]); }
    for (let y = 0; y < h; y++) { touch.add(L[y * w]); touch.add(L[y * w + w - 1]); }
    touch.delete(0);
    const edge = own(cv.Mat.zeros(h, w, cv.CV_8U)), band = 0.15 * Math.min(w, h), E = edge.data;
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
    const keep = (list, minArea, minFill, inside) => {
      for (let i = 0; i < list.size(); i++) {
        const c = own(list.get(i)), area = cv.contourArea(c), { x, y, width, height } = cv.boundingRect(c);
        if (area < minArea * n || area < minFill * width * height) continue;
        if (inside && (x < 3 || y < 3 || x + width > w - 3 || y + height > h - 3)) continue;
        cv.rectangle(photo, new cv.Point(x - 2, y - 2), new cv.Point(x + width + 1, y + height + 1), new cv.Scalar(255), -1);
      }
    };
    keep(blobs, 0.002, 0.5, false);
    keep(greyBlobs, 0.006, 0.8, true);        // হালকা সাদা-কালো ছবি: চারকোনা ও page এর ভেতরে; ছায়া এমন হয় না

    // যেসব জায়গায় কাগজ দেখা যায় না, সেখানে পাশের কাগজের রং দিয়ে ভরাট
    const hole = own(new cv.Mat()), bg = own(new cv.Mat());
    cv.bitwise_or(edge, photo, hole);
    cv.inpaint(near, hole, bg, 3, cv.INPAINT_TELEA);
    cv.medianBlur(bg, bg, 11);
    cv.GaussianBlur(bg, bg, new cv.Size(0, 0), 3);

    const full = page.size();
    cv.resize(bg, bg, full, 0, 0, cv.INTER_LINEAR);
    cv.resize(edge, edge, full, 0, 0, cv.INTER_NEAREST);
    cv.resize(photo, photo, full, 0, 0, cv.INTER_NEAREST);
    cv.divide(page, bg, page, 255);
    page.setTo(new cv.Scalar(255, 255, 255), edge);
    return photo;
  }

  // ---------- ৪. লেখার লাইন দেখে কত ডিগ্রি কাত তা বের করা ----------
  function skewAngle(page) {
    return scope(own => {
      const g = shrink(own, page, 1000), xs = [], ys = [];
      cv.cvtColor(g, g, cv.COLOR_RGB2GRAY);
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

  function magic(own, page, photo) {
    const w = page.cols, h = page.rows, n = w * h, tile = Math.round(Math.max(w, h) / 60);
    const soft = own(new cv.Mat()), sharp = own(new cv.Mat()), grey = own(new cv.Mat());
    cv.blur(page, soft, new cv.Size(5, 5));   // GaussianBlur এর চেয়ে ৭ গুণ দ্রুত, ফল প্রায় একই
    cv.addWeighted(page, 1.7, soft, -0.7, 0, sharp);
    cv.cvtColor(soft, grey, cv.COLOR_RGB2GRAY);

    // প্রতি ঘরে (প্রায় ৫ মিমি) কালি কতটা গাঢ় তা মাপা, যাতে একই page এর ফ্যাকাশে লেখাও স্পষ্ট হয়
    const gw = Math.ceil(w / tile), gh = Math.ceil(h / tile);
    const ink = own(new cv.Mat(gh, gw, cv.CV_8U, new cv.Scalar(255)));
    const lum = grey.data, cell = ink.data;     // .data প্রতিবার নতুন view বানায়, তাই loop এর বাইরে
    for (let y = 0, i = 0; y < h; y++) for (let t = ((y / tile) | 0) * gw, x = 0; x < w; t++) {
      let low = cell[t];
      for (const end = Math.min(x + tile, w); x < end; x++, i++) if (lum[i] < low) low = lum[i];
      cell[t] = low;
    }
    const inked = Array.from(cell).filter(v => v < 190).sort((a, b) => a - b);
    const usual = inked.length ? inked[inked.length >> 1] : DARK;
    cell.forEach((v, t) => { cell[t] = clamp(v < 190 ? v : usual, DARK, PALE); });
    cv.resize(ink, ink, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR);

    const s = sharp.data, d = page.data, ph = photo.data, k = ink.data;
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      if (ph[i]) continue;                    // ছবির জায়গায় শুধু আলো ঠিক, contrast নয়
      const r = s[j], g = s[j + 1], b = s[j + 2];
      if (r >= WHITE && g >= WHITE && b >= WHITE) { d[j] = d[j + 1] = d[j + 2] = 255; continue; }   // কাগজ
      const v = INK[(k[i] << 8) + ((r * 77 + g * 150 + b * 29) >> 8)];
      const c = clamp((Math.max(r, g, b) - Math.min(r, g, b) - 20) / 30, 0, 1);
      d[j] = v + (COLOUR[r] - v) * c;
      d[j + 1] = v + (COLOUR[g] - v) * c;
      d[j + 2] = v + (COLOUR[b] - v) * c;
    }
  }

  // ---------- ৬. আশেপাশে কোনো লেখা নেই এমন ছোট ফোঁটা মোছা ----------
  // মাপ ইচ্ছা করেই ছোট (A4 এ ০.৭ মিমি), যাতে ঘরের "-" বা ":" মুছে না যায়।
  function despeckle(own, page) {
    const long = Math.max(page.cols, page.rows), k = Math.round(long / 130), max = long * 0.0024;
    const ink = own(new cv.Mat()), fat = own(new cv.Mat());
    cv.cvtColor(page, ink, cv.COLOR_RGB2GRAY);
    cv.threshold(ink, ink, 215, 255, cv.THRESH_BINARY_INV);
    cv.dilate(ink, fat, rect(own, k));
    const labels = own(new cv.Mat()), stats = own(new cv.Mat());
    const count = cv.connectedComponentsWithStats(fat, labels, stats, own(new cv.Mat()));
    const small = new Uint8Array(count);
    for (let i = 1; i < count; i++) {
      small[i] = stats.intAt(i, cv.CC_STAT_WIDTH) - k < max && stats.intAt(i, cv.CC_STAT_HEIGHT) - k < max ? 1 : 0;
    }
    const L = labels.data32S, d = page.data, m = Math.round(long * 0.004), w = page.cols, h = page.rows;
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      if (small[L[i]] || x < m || y < m || x >= w - m || y >= h - m) d[i * 3] = d[i * 3 + 1] = d[i * 3 + 2] = 255;
    }
  }

  // image: ImageData। quad: চার কোনা (না দিলে নিজে খুঁজবে)। ফল: { image, quad }
  function process(image, quad, rot = 0) {
    return scope(own => {
      const src = own(cv.matFromImageData(image));
      quad = quad || detectQuad(src) || FULL;
      const page = flatten(own, src, quad, rot);
      const photo = normalise(own, page);
      const deg = skewAngle(page);
      if (deg) {
        rotate(page, deg, new cv.Scalar(255, 255, 255));
        rotate(photo, deg, new cv.Scalar(0));
      }
      magic(own, page, photo);
      despeckle(own, page);
      const rgba = own(new cv.Mat());
      cv.cvtColor(page, rgba, cv.COLOR_RGB2RGBA);
      return { image: new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows), quad, deg };
    });
  }

  return { process, FULL };
})();
