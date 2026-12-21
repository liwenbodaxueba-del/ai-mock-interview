'use strict';

const form = document.getElementById('form');
const errEl = document.getElementById('err');
const btn = document.getElementById('submitBtn');

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 2600);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errEl.textContent = '';
  btn.disabled = true;
  btn.textContent = 'Preparing your session\u2026';

  const payload = {
    code: document.getElementById('code').value.trim().toUpperCase(),
    name: document.getElementById('name').value.trim(),
    studentNo: document.getElementById('studentNo').value.trim()
  };

  try {
    const res = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not start a session');

    sessionStorage.setItem('mi_session', JSON.stringify(data));
    location.href = '/interview';
  } catch (err) {
    errEl.textContent = err.message;
    btn.disabled = false;
    btn.textContent = 'Continue';
  }
});

window.addEventListener('load', async () => {
  try {
    const health = await (await fetch('/api/health')).json();
    if (!health.llm || !health.asr) {
      const note = document.createElement('div');
      note.className = 'tiny';
      note.style.cssText = 'margin-top:12px;color:#ffcf7a;background:rgba(255,176,32,.08);border:1px solid rgba(255,176,32,.2);padding:10px 12px;border-radius:9px';
      note.textContent = 'Demo mode: speech-to-text or LLM key is not configured, so scores are heuristic placeholders. Add keys in .env for real assessment.';
      document.querySelector('.card').appendChild(note);
    }
  } catch {}
});
