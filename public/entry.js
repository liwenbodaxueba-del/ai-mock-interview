'use strict';

const form = document.getElementById('form');
const errEl = document.getElementById('err');
const btn = document.getElementById('submitBtn');

const schoolSel = document.getElementById('schoolSel');
const degreeSel = document.getElementById('degreeSel');
const progSel = document.getElementById('progSel');
const industrySel = document.getElementById('industrySel');
const companySel = document.getElementById('companySel');

let TRACK = 'school';
let CATALOG = { schools: [], industries: [] };

const GENERAL = '\u901a\u7528';

function fill(sel, options, placeholder) {
  sel.innerHTML = '';
  const head = document.createElement('option');
  head.value = '';
  head.textContent = placeholder;
  sel.appendChild(head);
  for (const o of options) {
    const el = document.createElement('option');
    el.value = o.value;
    el.textContent = o.label;
    sel.appendChild(el);
  }
  sel.value = '';
}

function currentSchool() {
  return CATALOG.schools.find((s) => s.school === schoolSel.value) || null;
}

function currentDegree() {
  const s = currentSchool();
  return s ? s.degrees.find((d) => d.degree === degreeSel.value) || null : null;
}

function currentIndustry() {
  return CATALOG.industries.find((i) => i.industry === industrySel.value) || null;
}

function renderDegrees() {
  const s = currentSchool();
  fill(degreeSel, s ? s.degrees.map((d) => ({ value: d.degree, label: d.degree })) : [], GENERAL + ' · 学位不限');
  degreeSel.disabled = !s;
  // A school with a single degree should not make anyone pick it twice.
  if (s && s.degrees.length === 1) degreeSel.value = s.degrees[0].degree;
  renderProgrammes();
}

function renderProgrammes() {
  const d = currentDegree();
  fill(progSel, d ? d.programmes.map((p) => ({ value: p.id, label: p.name })) : [], GENERAL + ' · 专业不限');
  progSel.disabled = !d;
}

function renderCompanies() {
  const i = currentIndustry();
  fill(companySel, i ? i.companies.map((c) => ({ value: c.id, label: c.name })) : [], GENERAL + ' · 公司不限');
  companySel.disabled = !i;
}

function showTrack(track) {
  TRACK = track;
  document.getElementById('schoolGroup').hidden = track !== 'school';
  document.getElementById('jobGroup').hidden = track !== 'job';
  for (const b of document.querySelectorAll('#trackSwitch button')) {
    b.classList.toggle('on', b.dataset.track === track);
  }
}

function wireCascade() {
  schoolSel.addEventListener('change', renderDegrees);
  degreeSel.addEventListener('change', renderProgrammes);
  industrySel.addEventListener('change', renderCompanies);
  for (const b of document.querySelectorAll('#trackSwitch button')) {
    b.addEventListener('click', () => showTrack(b.dataset.track));
  }
}

async function loadCatalog() {
  try {
    const res = await fetch('/api/catalog');
    if (res.ok) CATALOG = await res.json();
  } catch {}
  fill(schoolSel, CATALOG.schools.map((s) => ({ value: s.school, label: s.school })), GENERAL + ' · 学校不限');
  fill(industrySel, CATALOG.industries.map((i) => ({ value: i.industry, label: i.industry })), GENERAL + ' · 行业不限');
  renderDegrees();
  renderCompanies();
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errEl.textContent = '';
  btn.disabled = true;
  btn.textContent = 'Preparing your session\u2026';

  const payload = {
    track: TRACK,
    programmeId: TRACK === 'school' ? progSel.value : '',
    companyId: TRACK === 'job' ? companySel.value : '',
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
  wireCascade();
  await loadCatalog();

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
