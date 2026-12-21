'use strict';

/* ---------------------------------------------------------------- state */

const S = (() => {
  try {
    return JSON.parse(sessionStorage.getItem('mi_session') || 'null');
  } catch {
    return null;
  }
})();

if (!S || !S.sessionId) location.replace('/');

const $ = (id) => document.getElementById(id);
const ring = $('ring');
const ringnum = $('ringnum');
const qtext = $('qtext');
const qmeta = $('qmeta');
const hint = $('hint');
const actions = $('actions');
const dots = $('dots');
const phaseChip = $('phaseChip');
const recBadge = $('recBadge');
const previewMeta = $('previewMeta');
const footHint = $('footHint');

$('tplName').textContent = S.template.name;
$('sessId').textContent = 'session ' + S.sessionId;
$('ruleLine').textContent =
  `${S.questions.length} questions \u00b7 ${S.template.prepSeconds}s preparation \u00b7 ` +
  `${S.template.answerSeconds}s answer \u00b7 one take each \u00b7 no pause`;
qmeta.textContent = `Question 1 of ${S.questions.length}`;

let stream = null;
let mime = '';
let rec = null;
let chunks = [];
let current = 0;
let phase = 'check';
let rafId = null;
let stopRecResolve = null;
let countdownResolve = null;
let answerStart = 0;

const TYPE_LABEL = {
  motivation: 'Motivation',
  behavioral: 'Behavioural',
  critical: 'Critical thinking',
  reflective: 'Reflective'
};

/* ---------------------------------------------------------------- utils */

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 3000);
}

function setPhase(name) {
  phase = name;
  const map = {
    prep: ['Preparing', 'chip'],
    record: ['Recording', 'chip rec'],
    upload: ['Saving', 'chip'],
    done: ['Done', 'chip']
  };
  const [label, cls] = map[name] || ['Ready', 'chip'];
  phaseChip.className = cls;
  phaseChip.innerHTML = name === 'record' ? '<span class="pulse"></span>REC' : label;
}

function renderDots() {
  dots.innerHTML = '';
  for (let i = 0; i < S.template.questionCount; i++) {
    const d = document.createElement('div');
    d.className = 'dot' + (i < current ? ' done' : i === current ? ' active' : '');
    dots.appendChild(d);
  }
}

function pickMime() {
  if (!window.MediaRecorder) return '';
  const list = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4'
  ];
  for (const t of list) {
    try {
      if (MediaRecorder.isTypeSupported(t)) return t;
    } catch {}
  }
  return '';
}

function startCountdown(total, onTick) {
  const t0 = performance.now();
  cancelAnimationFrame(rafId);
  const step = () => {
    const remain = Math.max(0, total - (performance.now() - t0) / 1000);
    onTick(remain, total);
    if (remain <= 0) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(step);
  };
  step();
}

function stopCountdown() {
  cancelAnimationFrame(rafId);
  rafId = null;
}

/* --------------------------------------------------------------- camera */

async function openCamera(videoEl) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('This browser cannot access the camera. Use Chrome, Edge, or Safari 17+.');
  }
  const s = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  });
  videoEl.srcObject = s;
  videoEl.muted = true;
  await videoEl.play().catch(() => {});
  return s;
}

function micMeter(streamObj) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  const ctx = new AC();
  const src = ctx.createMediaStreamSource(streamObj);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const data = new Uint8Array(analyser.frequencyBinCount);
  const bar = $('micBar');
  const loop = () => {
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i] - 128) / 128;
      if (v > peak) peak = v;
    }
    bar.style.width = Math.min(100, Math.round(peak * 180)) + '%';
    bar.style.background = peak > 0.02 ? 'var(--teal)' : 'var(--warn)';
    requestAnimationFrame(loop);
  };
  loop();
}

/* ---------------------------------------------------------------- check */

let checkReady = false;
let videoOk = false;

function pickAudioMime() {
  if (!window.MediaRecorder) return '';
  const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  for (const t of list) {
    try {
      if (MediaRecorder.isTypeSupported(t)) return t;
    } catch {}
  }
  return '';
}

async function initCheck() {
  const checkVideo = $('checkVideo');
  const checkMeta = $('checkMeta');
  const errEl = $('checkErr');
  const stateBadge = $('checkState');

  checkReady = false;
  videoOk = false;
  errEl.textContent = '';
  stateBadge.textContent = 'Checking devices';
  stateBadge.className = 'badge';
  $('retryBtn').classList.add('hide');

  try {
    stream = await openCamera(checkVideo);
    videoOk = true;
  } catch (videoErr) {
    // Camera may be absent, busy, or blocked. A spoken interview still works
    // with audio only, so never dead-end the candidate here.
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      checkVideo.removeAttribute('src');
      checkMeta.textContent = 'Audio only \u00b7 no camera';
    } catch (audioErr) {
      checkReady = false;
      stateBadge.textContent = 'No mic or camera';
      stateBadge.className = 'badge bad';
      $('retryBtn').classList.remove('hide');
      errEl.textContent =
        'No microphone or camera is available (' + audioErr.message + '). Allow access in the address bar, plug in a headset, then press Retry. You can still start the interview after that.';
      $('beginBtn').disabled = true;
      return;
    }
  }

  mime = videoOk ? pickMime() : pickAudioMime();
  micMeter(stream);
  checkReady = true;

  if (!mime) {
    stateBadge.textContent = 'Recorder unavailable';
    stateBadge.className = 'badge bad';
    errEl.textContent = 'This browser cannot record audio. Please open the page in Chrome, Edge, or Safari 17+.';
    $('beginBtn').disabled = true;
    return;
  }

  stateBadge.textContent = videoOk ? 'Camera and mic ready' : 'Mic only \u00b7 no camera';
  stateBadge.className = 'badge ok';
  checkMeta.textContent = (videoOk ? 'Live \u00b7 ' : 'Audio only \u00b7 ') + mime.replace(/^(video|audio)\//, '');
  $('beginBtn').disabled = false;
  previewMeta.textContent = videoOk ? 'Camera preview' : 'Audio only \u00b7 no camera';
  $('testBtn').disabled = false;
}

$('retryBtn').addEventListener('click', () => {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  initCheck();
});

/* test take */
let testRec = null;
let testChunks = [];
let testBlobUrl = null;

$('testBtn').addEventListener('click', async () => {
  if (!checkReady) return;
  const btn = $('testBtn');
  const note = $('testNote');
  const video = $('checkVideo');

  if (testBlobUrl) {
    URL.revokeObjectURL(testBlobUrl);
    testBlobUrl = null;
  }

  if (!mime) return;
  video.srcObject = stream;
  video.muted = true;
  video.controls = false;

  testChunks = [];
  let recObj;
  try {
    recObj = new MediaRecorder(stream, recorderOptions(mime));
  } catch (e) {
    note.textContent = 'Recorder unavailable: ' + e.message;
    return;
  }
  testRec = recObj;
  recObj.ondataavailable = (e) => {
    if (e.data && e.data.size) testChunks.push(e.data);
  };
  recObj.onstop = () => {
    const blob = new Blob(testChunks, { type: (recObj.mimeType || mime).split(';')[0] });
    testBlobUrl = URL.createObjectURL(blob);
    video.srcObject = null;
    video.src = testBlobUrl;
    video.controls = true;
    video.muted = false;
    video.play().catch(() => {});
    btn.textContent = 'Record again';
    $('retestBtn').disabled = false;
    note.textContent = `Test clip \u00b7 ${(blob.size / 1024 / 1024).toFixed(1)} MB`;
  };

  recObj.start(500);
  btn.disabled = true;
  let left = 10;
  note.textContent = `Recording\u2026 ${left}s`;
  const iv = setInterval(() => {
    left--;
    note.textContent = `Recording\u2026 ${Math.max(left, 0)}s`;
    if (left <= 0) {
      clearInterval(iv);
      if (recObj.state !== 'inactive') recObj.stop();
      btn.disabled = false;
    }
  }, 1000);
});

$('retestBtn').addEventListener('click', async () => {
  const video = $('checkVideo');
  if (testBlobUrl) {
    URL.revokeObjectURL(testBlobUrl);
    testBlobUrl = null;
  }
  video.removeAttribute('src');
  video.controls = false;
  video.muted = true;
  video.srcObject = stream;
  video.play().catch(() => {});
  $('testBtn').textContent = 'Test take (10s)';
  $('retestBtn').disabled = true;
  $('testNote').textContent = '';
});

/* ------------------------------------------------------------- recording */

function recorderOptions(type) {
  const opts = { mimeType: type };
  if (type.startsWith('video/')) opts.videoBitsPerSecond = 2500000;
  else opts.audioBitsPerSecond = 128000;
  return opts;
}

function startRecording() {
  return new Promise((resolve, reject) => {
    chunks = [];
    try {
      rec = new MediaRecorder(stream, recorderOptions(mime));
    } catch (err) {
      return reject(err);
    }
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    };
    rec.onerror = (e) => reject(e.error || new Error('Recorder error'));
    rec.onstop = () => resolve(new Blob(chunks, { type: (rec.mimeType || mime).split(';')[0] }));
    rec.start(1000);
  });
}

function requestStop(interrupted) {
  if (stopRecResolve) {
    const r = stopRecResolve;
    stopRecResolve = null;
    r(Boolean(interrupted));
  }
}

function upload(blob, position, duration, interrupted, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/sessions/${S.sessionId}/answers/${position}`);
    xhr.setRequestHeader('Content-Type', blob.type || 'video/webm');
    xhr.setRequestHeader('X-Duration', duration.toFixed(1));
    xhr.setRequestHeader('X-Interrupted', interrupted ? '1' : '0');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText || '{}'));
        } catch {
          resolve({});
        }
      } else {
        let msg = `Upload failed (${xhr.status})`;
        try {
          msg = JSON.parse(xhr.responseText).error || msg;
        } catch {}
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error('Network error while uploading'));
    xhr.ontimeout = () => reject(new Error('Upload timed out'));
    xhr.send(blob);
  });
}

/* ---------------------------------------------------------------- phases */

function clearActions() {
  actions.innerHTML = '';
}

function addButton(label, cls, onClick) {
  const b = document.createElement('button');
  b.className = 'btn ' + cls;
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', onClick);
  actions.appendChild(b);
  return b;
}

async function runPrep() {
  setPhase('prep');
  clearActions();
  const skip = addButton("I'm ready \u2014 start now", 'primary', () => {
    skip.disabled = true;
    if (countdownResolve) {
      const r = countdownResolve;
      countdownResolve = null;
      r();
    }
  });

  hint.textContent = `You have ${S.template.prepSeconds} seconds to prepare. Recording starts automatically when the timer ends.`;
  ring.classList.remove('rec', 'warn');
  ringnum.textContent = S.template.prepSeconds;

  await new Promise((resolve) => {
    countdownResolve = resolve;
    startCountdown(S.template.prepSeconds, (remain, total) => {
      ringnum.textContent = Math.ceil(remain);
      ring.style.setProperty('--p', String(Math.max(0, remain / total)));
      if (remain <= 0) {
        if (countdownResolve) {
          const r = countdownResolve;
          countdownResolve = null;
          r();
        }
      }
    });
  });
  stopCountdown();
  skip.disabled = true;
}

async function runRecord(index) {
  setPhase('record');
  clearActions();
  recBadge.classList.add('on');
  ring.classList.add('rec');
  ring.classList.remove('warn');
  previewMeta.textContent = 'You are being recorded';
  hint.textContent = 'Speak now. Aim for 80\u201390 seconds. The take ends automatically at the limit.';

  const limit = S.template.answerSeconds;
  addButton('Finish this answer', 'ghost sm', () => requestStop(false));

  const blobP = startRecording();
  answerStart = performance.now();

  let interrupted = false;
  const stopP = new Promise((res) => {
    stopRecResolve = res;
  });

  startCountdown(limit, (remain, total) => {
    ringnum.textContent = Math.ceil(remain);
    ring.style.setProperty('--p', String(Math.max(0, remain / total)));
    if (remain <= 10) ring.classList.add('warn');
    if (remain <= 0) requestStop(false);
  });

  interrupted = await stopP;
  stopCountdown();
  const duration = (performance.now() - answerStart) / 1000;

  if (rec && rec.state !== 'inactive') {
    try {
      rec.stop();
    } catch {}
  }

  let blob;
  try {
    blob = await blobP;
  } catch (err) {
    toast('Recording failed: ' + err.message);
    blob = new Blob([], { type: 'video/webm' });
  }

  recBadge.classList.remove('on');
  previewMeta.textContent = videoOk ? 'Camera preview' : 'Audio only \u00b7 no camera';

  setPhase('upload');
  clearActions();
  hint.textContent = interrupted ? 'Interrupted. Saving what was captured\u2026' : 'Saving your answer\u2026';
  ring.classList.remove('rec', 'warn');
  ring.style.setProperty('--p', '1');
  ringnum.textContent = '\u2191';

  try {
    await upload(blob, index, duration, interrupted, (p) => {
      ringnum.textContent = Math.round(p * 100) + '%';
      hint.textContent = 'Uploading\u2026 ' + Math.round(p * 100) + '%';
    });
  } catch (err) {
    toast(err.message + ' \u2014 retrying once');
    try {
      await upload(blob, index, duration, interrupted, () => {});
    } catch (err2) {
      toast('Could not upload this answer: ' + err2.message);
    }
  }
}

async function runQuestion(index) {
  current = index;
  const q = S.questions[index];
  renderDots();
  qmeta.textContent = `Question ${index + 1} of ${S.questions.length} \u00b7 ${TYPE_LABEL[q.type] || q.type}`;
  qtext.textContent = q.text;
  ring.style.setProperty('--p', '1');

  await runPrep();
  await runRecord(index);

  if (index + 1 < S.questions.length) {
    qtext.textContent = 'Next question';
    await new Promise((r) => setTimeout(r, 600));
    await runQuestion(index + 1);
  } else {
    await finish();
  }
}

async function finish() {
  setPhase('done');
  qtext.textContent = 'All done. Scoring your answers.';
  qmeta.textContent = 'Submitted';
  hint.textContent = 'Your teacher can also review and re-score everything later.';
  clearActions();
  ring.style.setProperty('--p', '1');
  ringnum.textContent = '\u2713';
  try {
    await fetch(`/api/sessions/${S.sessionId}/finish`, { method: 'POST' });
  } catch {}
  setTimeout(() => {
    location.href = '/result?id=' + encodeURIComponent(S.sessionId);
  }, 700);
}

/* ------------------------------------------------------------ life cycle */

$('beginBtn').addEventListener('click', async () => {
  if (!checkReady || !mime) return;
  $('checkOverlay').classList.add('hide');
  if (videoOk && stream) {
    const pv = $('preview');
    pv.srcObject = stream;
    pv.muted = true;
    pv.play().catch(() => {});
  }
  previewMeta.textContent = videoOk ? 'Camera preview' : 'Audio only \u00b7 no camera';
  footHint.textContent = 'Do not refresh, close this tab, or switch apps while recording.';
  await runQuestion(0);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && phase === 'record') {
    toast('You left the page. This answer was submitted as interrupted.');
    requestStop(true);
  }
});

window.addEventListener('beforeunload', (e) => {
  if (phase === 'prep' || phase === 'record' || phase === 'upload') {
    e.preventDefault();
    e.returnValue = '';
    return '';
  }
});

window.addEventListener('pagehide', () => {
  if (stream) stream.getTracks().forEach((t) => t.stop());
});

initCheck();
renderDots();
