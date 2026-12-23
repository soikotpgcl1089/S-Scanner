// App এর ভেতরের live camera: কাগজের কিনারা দেখায়, ছবি তোলে, তারপর addFiles() বা addCard() এ দেয়।
const Camera = (() => {
  const video = $('#finder video'), edge = $('#finder polygon'), shutter = $('#shutter');
  let stream = null, turn = 0;                 // turn: কতবার খোলা/বন্ধ হয়েছে; দেরিতে আসা camera চেনার জন্য
  let shots = [], kind = 'scan', target, many = false, missed = 0;

  async function open(k, d) {
    if (k !== kind || d !== target) shots = [];
    kind = k;
    target = d;
    paint();
    const mine = ++turn;
    $('#cam-off').hidden = true;
    $('#finder').hidden = $('#torch').hidden = true;
    shutter.disabled = true;
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 2560 }, height: { ideal: 1920 } },
      });
      if (mine !== turn) return stop(s);
      stream = s;
    } catch (e) {
      if (mine === turn) off(e);
      return;
    }
    video.srcObject = stream;
    await video.play();
    if (mine !== turn) return;
    $('#finder').hidden = shutter.disabled = false;
    const [track] = stream.getVideoTracks();
    $('#torch').hidden = !track.getCapabilities?.().torch;
    $('#torch').setAttribute('aria-pressed', false);
    cvReady.then(() => look(mine));
  }

  function off(e) {
    $('#cam-off p').textContent = e.name === 'NotAllowedError'
      ? 'Camera ব্যবহারের অনুমতি নেই। Browser এর site settings থেকে অনুমতি দিন, অথবা নিচের বাটন ব্যবহার করুন।'
      : 'এখানে camera চালু করা যাচ্ছে না। নিচের বাটন দিয়ে ছবি দিন।';
    $('#cam-off').hidden = false;
  }

  const stop = s => s?.getTracks().forEach(t => t.stop());
  function close() {
    turn++;
    stop(stream);
    stream = video.srcObject = null;
    edge.setAttribute('points', '');
  }

  function paint() {
    $('#cam-say').textContent = kind === 'scan' ? '' : shots.length ? 'এবার কার্ডের পেছনের দিক' : 'কার্ডের সামনের দিক';
    $('#finder').classList.toggle('card', kind === 'id');
    $$('.modes button').forEach(b => { b.setAttribute('aria-pressed', b.dataset.kind === kind); });
    $$('#many button').forEach((b, i) => { b.setAttribute('aria-pressed', !!i === many); });
    $('.modes').hidden = !!target || shots.length > 0;
    $('#many').hidden = kind === 'id' || shots.length > 0;
    $('#done').hidden = !shots.length;
    if (!shots.length) return;
    showImage($('#done img'), shots.at(-1));
    $('#done span').textContent = bn(shots.length);
  }

  // কয়েকবার পর পর না পেলে তবেই দাগ সরাই, নইলে কাঁপে
  function look(mine) {
    if (mine !== turn) return;
    const w = video.videoWidth, h = video.videoHeight;
    if (w && !shutter.disabled) {
      const k = 600 / Math.max(w, h), [c, x] = canvasOf(Math.round(w * k), Math.round(h * k));
      x.drawImage(video, 0, 0, c.width, c.height);
      const quad = Scan.detect(x.getImageData(0, 0, c.width, c.height));
      missed = quad ? 0 : missed + 1;
      if (quad || missed > 3) edge.setAttribute('points', quad ? quad.map(p => p.join()).join(' ') : '');
    }
    setTimeout(look, 250, mine);
  }

  // সম্ভব হলে camera র পূর্ণ মানের ছবি, না হলে video র frame
  async function photo() {
    if (window.ImageCapture) {
      const late = new Promise((_, fail) => setTimeout(fail, 5000, new Error('takePhoto দেরি করছে')));
      try { return await Promise.race([new ImageCapture(stream.getVideoTracks()[0]).takePhoto(), late]); }
      catch (e) { console.warn(e); }
    }
    const [c, x] = canvasOf(video.videoWidth, video.videoHeight);
    x.drawImage(video, 0, 0);
    return toJpeg(c, 0.95);
  }

  function take(files) {
    shots.push(...files);
    if (kind === 'id' ? shots.length >= 2 : !many || !stream) finish();
    else paint();
  }

  function finish() {
    const got = shots;
    shots = [];
    if (kind === 'id') addCard(got.slice(0, 2));
    else addFiles(got, target, target ? '' : 'Scan ' + stamp());
  }

  shutter.onclick = async () => {
    shutter.disabled = true;
    const mine = turn;
    $('#finder').classList.add('flash');
    const blob = await photo();
    $('#finder').classList.remove('flash');
    if (mine !== turn) return;
    shutter.disabled = false;
    take([blob]);
  };
  $('#done').onclick = finish;
  $$('#many button').forEach((b, i) => { b.onclick = () => { many = !!i; paint(); }; });
  $$('.modes button').forEach(b => { b.onclick = () => location.replace('#camera/' + b.dataset.kind); });
  $('#torch').onclick = async () => {
    const on = $('#torch').getAttribute('aria-pressed') !== 'true';
    await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] });
    $('#torch').setAttribute('aria-pressed', on);
  };
  $('#cam-x').onclick = async () => {
    if (shots.length && !await ask(`তোলা ${bn(shots.length)}টি ছবি বাদ দেবেন?`)) return;
    shots = [];
    location.replace(target ? '#doc/' + target.id : '#home');
  };
  video.onresize = () => video.style.setProperty('--r', video.videoWidth / video.videoHeight);

  return { open, close, take };
})();
