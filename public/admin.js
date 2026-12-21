'use strict';

const $ = (id) => document.getElementById(id);

let QUESTIONS = [];
let TEMPLATES = [];
let RUBRIC = [];
let SESSIONS = [];
let CURRENT_SESSION = null;

/* ----------------------------------------------------------------- utils */

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 2800);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    ...opts
  });
  if (res.status === 401) {
    showLogin();
    throw new Error('Not signed in');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

/* ------------------------------------------------------------------ auth */

function showLogin() {
  $('login').classList.remove('hide');
  $('app').classList.add('hide');
  $('logoutBtn').classList.add('hide');
}

function showApp() {
  $('login').classList.add('hide');
  $('app').classList.remove('hide');
  $('logoutBtn').classList.remove('hide');
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginErr').textContent = '';
  try {
    await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password: $('pw').value })
    });
    await boot();
  } catch (err) {
    $('loginErr').textContent = 'Wrong password';
  }
});

$('logoutBtn').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST' });
  showLogin();
});

/* ------------------------------------------------------------------ tabs */

document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
    t.classList.add('active');
    // Drive the panels off the tabs themselves, so adding a tab needs no second edit here.
    document.querySelectorAll('#app section').forEach((panel) => {
      panel.classList.toggle('hide', panel.id !== 'panel-' + t.dataset.tab);
    });
  });
});

/* --------------------------------------------------------------- records */

async function loadSessions() {
  const data = await api('/api/admin/sessions');
  SESSIONS = data.sessions || [];

  const scored = SESSIONS.filter((s) => s.status === 'scored');
  const aiVals = scored.map((s) => s.aiPercent).filter((v) => typeof v === 'number');
  const hVals = SESSIONS.map((s) => s.humanPercent).filter((v) => typeof v === 'number');

  $('stats').innerHTML = [
    ['Sessions', SESSIONS.length],
    ['Scored', scored.length],
    ['Average AI', aiVals.length ? Math.round(aiVals.reduce((a, b) => a + b, 0) / aiVals.length) : '\u2014'],
    ['Average human', hVals.length ? Math.round(hVals.reduce((a, b) => a + b, 0) / hVals.length) : '\u2014']
  ]
    .map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`)
    .join('');

  const tb = $('sessTable').querySelector('tbody');
  tb.innerHTML = SESSIONS.map(
    (s) => `<tr>
      <td>${esc(s.studentName)}</td>
      <td class="mono tiny">${esc(s.studentNo)}</td>
      <td class="small">${esc(s.target || '')}</td>
      <td class="small muted">${esc(s.templateName)}</td>
      <td><span class="badge ${s.kind === 'job' ? 'warn' : ''}">${esc(s.kind || 'school')}</span></td>
      <td class="num">${s.answered}</td>
      <td class="num">${s.aiPercent != null ? Math.round(s.aiPercent) : '\u2014'}</td>
      <td class="num">${s.humanPercent != null ? Math.round(s.humanPercent) : '\u2014'}</td>
      <td><span class="badge ${s.status === 'scored' ? 'ok' : 'warn'}">${esc(s.status)}</span></td>
      <td class="tiny muted">${s.startedAt ? new Date(s.startedAt).toLocaleString() : ''}</td>
      <td><button class="btn sm ghost" data-open="${esc(s.id)}" type="button">Open</button></td>
    </tr>`
  ).join('');

  tb.querySelectorAll('[data-open]').forEach((btn) => {
    btn.addEventListener('click', () => openDetail(btn.dataset.open));
  });
}

$('refreshBtn').addEventListener('click', () => loadSessions().then(() => toast('Refreshed')));

/* ----------------------------------------------------------- detail view */

async function openDetail(id) {
  const rep = await api('/api/admin/sessions/' + id);
  CURRENT_SESSION = rep;
  $('detailOverlay').classList.remove('hide');

  $('dTitle').textContent = rep.session.studentName;
  $('dSub').textContent = `${rep.session.studentNo} · ${rep.session.templateName} · ${rep.session.status} · AI ${
    rep.totals.aiPercent != null ? Math.round(rep.totals.aiPercent) : '\u2014'
  }${rep.totals.humanPercent != null ? ' · human ' + Math.round(rep.totals.humanPercent) : ''}`;

  const body = $('dBody');
  body.innerHTML = rep.answers
    .map((a) => {
      const s = a.summary || {};
      const rows = rep.rubric
        .map((r) => {
          const sc = a.scores.find((x) => x.dimension === r.name) || {};
          const opts = [1, 2, 3, 4, 5]
            .map((n) => `<option value="${n}" ${sc.humanScore === n ? 'selected' : ''}>${n}</option>`)
            .join('');
          return `<tr>
            <td style="width:150px">${esc(r.name)} <span class="tiny muted">${Math.round(r.weight * 100)}%</span></td>
            <td class="num" style="width:56px">${sc.aiScore != null ? sc.aiScore : '\u2014'}</td>
            <td class="small muted">${esc(sc.aiReason || '')}</td>
            <td style="width:96px">
              <select class="score-input" data-pos="${a.position}" data-dim="${esc(r.name)}">
                <option value="">\u2014</option>${opts}
              </select>
            </td>
            <td style="width:200px">
              <input class="score-input" style="width:100%;text-align:left" data-comment-pos="${a.position}" data-dim="${esc(r.name)}" placeholder="note" value="${esc(sc.humanComment || '')}">
            </td>
          </tr>`;
        })
        .join('');

      return `<div class="qa" data-pos="${a.position}">
        <div class="qa-head">
          <div>
            <div class="eyebrow" style="margin-bottom:6px">Q${a.position + 1} · ${esc(a.type)}</div>
            <div style="font-weight:600">${esc(a.question)}</div>
            <div class="tiny muted" style="margin-top:8px">
              ${Number(a.duration || 0).toFixed(0)}s
              ${a.interrupted ? ' · <span style="color:#ff9d9d">interrupted</span>' : ''}
              ${a.summary ? ' · AI ' + Math.round(s.percent) : ''}
            </div>
          </div>
          <div class="tiny muted" style="text-align:right;max-width:220px">${esc(a.transcript || 'no transcript').slice(0, 180)}</div>
        </div>
        <div class="qa-body">
          <div>
            ${a.videoUrl ? `<video controls preload="metadata" src="${esc(a.videoUrl)}"></video>` : '<p class="small muted">No recording.</p>'}
            ${s.skeleton ? `<div class="skeleton" style="margin-top:12px">${esc(s.skeleton)}</div>` : ''}
          </div>
          <div>
            <table>
              <thead><tr><th>Dimension</th><th>AI</th><th>Evidence</th><th>Human</th><th>Note</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
            <div class="row" style="margin-top:12px">
              <button class="btn sm primary" data-save="${a.position}" type="button">Save human scores</button>
              <span class="tiny muted">1–5, same scale as AI. Saved values override nothing until you export.</span>
            </div>
          </div>
        </div>
      </div>`;
    })
    .join('');

  body.querySelectorAll('[data-save]').forEach((btn) => {
    btn.addEventListener('click', () => saveHuman(Number(btn.dataset.save)));
  });
}

$('closeDetail').addEventListener('click', () => $('detailOverlay').classList.add('hide'));
$('detailOverlay').addEventListener('click', (e) => {
  if (e.target === $('detailOverlay')) $('detailOverlay').classList.add('hide');
});

$('rescoreBtn').addEventListener('click', async () => {
  if (!CURRENT_SESSION) return;
  await api(`/api/admin/sessions/${CURRENT_SESSION.session.id}/rescore`, { method: 'POST' });
  toast('Re-scoring started. Reopening in 4 seconds…');
  const id = CURRENT_SESSION.session.id;
  setTimeout(() => openDetail(id), 4000);
});

async function saveHuman(position) {
  const rep = CURRENT_SESSION;
  if (!rep) return;

  const target = rep.answers.find((x) => x.position === position);
  if (!target || !target.answerId) {
    toast('Missing answer id — reload the session');
    return;
  }

  const row = document.querySelector(`.qa[data-pos="${position}"]`);
  const selects = row.querySelectorAll('select[data-dim]');
  let saved = 0;

  for (const sel of selects) {
    const dimension = sel.dataset.dim;
    const value = sel.value === '' ? null : Number(sel.value);
    const comment = row.querySelector(`input[data-comment-pos="${position}"][data-dim="${CSS.escape(dimension)}"]`);
    await api('/api/admin/scores', {
      method: 'POST',
      body: JSON.stringify({
        answerId: target.answerId,
        dimension,
        humanScore: value,
        humanComment: comment ? comment.value : ''
      })
    });
    saved++;
  }
  toast(`Saved ${saved} dimensions`);
  await loadSessions();
}

/* ------------------------------------------------------------- questions */

const KIND_LABEL = { school: 'school', job: 'job' };

async function loadQuestions() {
  const data = await api('/api/admin/questions');
  QUESTIONS = data.questions || [];
  $('qCount').textContent = `${QUESTIONS.length} active`;
  const tb = $('qTable').querySelector('tbody');
  tb.innerHTML = QUESTIONS.map(
    (q) => `<tr>
      <td><span class="badge ${q.kind === 'job' ? 'warn' : ''}">${esc(KIND_LABEL[q.kind] || q.kind || 'school')}</span></td>
      <td><span class="badge">${esc(q.type)}</span></td>
      <td class="small">${esc(q.text)}</td>
      <td class="small muted">${esc(q.dimension || '')}</td>
      <td><button class="btn sm ghost" data-del="${esc(q.id)}" type="button">Disable</button></td>
    </tr>`
  ).join('');
  tb.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api('/api/admin/questions/' + b.dataset.del, { method: 'DELETE' });
      toast('Question disabled');
      loadQuestions();
    })
  );
  renderPool();
}

$('qForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api('/api/admin/questions', {
    method: 'POST',
    body: JSON.stringify({
      kind: $('qKind').value,
      type: $('qType').value,
      text: $('qText').value,
      dimension: $('qDim').value,
      good_points: $('qPoints').value
    })
  });
  $('qText').value = '';
  $('qDim').value = '';
  $('qPoints').value = '';
  toast('Question added');
  loadQuestions();
});

$('importBtn').addEventListener('click', async () => {
  const raw = $('csvBox').value.trim();
  if (!raw) return;
  const rows = parseCsv(raw);
  const data = await api('/api/admin/questions/import', {
    method: 'POST',
    body: JSON.stringify({ rows })
  });
  $('importNote').textContent = `Imported ${data.added} rows`;
  $('csvBox').value = '';
  loadQuestions();
});

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const cells = (line) => {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const header = cells(lines[0]).map((h) => h.toLowerCase());
  const hasHeader = header.some((h) => ['type', 'text', '题型', '题目', 'question'].includes(h));
  const body = hasHeader ? lines.slice(1) : lines;
  return body.map((line) => {
    const c = cells(line);
    return hasHeader
      ? Object.fromEntries(header.map((h, i) => [h, c[i]]))
      : { type: c[0], text: c[1], dimension: c[2], good_points: c[3] };
  });
}

/* ------------------------------------------------------------- templates */

async function loadTemplates() {
  const data = await api('/api/admin/templates');
  TEMPLATES = data.templates || [];
  const tb = $('tplTable').querySelector('tbody');
  tb.innerHTML = TEMPLATES.map(
    (t) => `<tr>
      <td>${esc(t.name)}${Number(t.lock_pool) ? ' <span class="badge warn">fixed script</span>' : ''}</td>
      <td><span class="badge ${t.kind === 'job' ? 'warn' : ''}">${esc(KIND_LABEL[t.kind] || t.kind || 'school')}</span></td>
      <td class="mono">${esc(t.code)}</td>
      <td class="num">${t.prep_seconds}s</td>
      <td class="num">${t.answer_seconds}s</td>
      <td class="num">${t.question_count}</td>
      <td class="num">${t.questionIds.length}</td>
    </tr>`
  ).join('');
}

function renderPool() {
  const box = $('tPool');
  if (!box) return;
  const kind = $('tKind') ? $('tKind').value : 'school';
  const pool = QUESTIONS.filter((q) => (q.kind || 'school') === kind);
  box.innerHTML = pool
    .map(
      (q) => `<label style="display:flex;gap:10px;align-items:flex-start;padding:6px 4px;font-size:13px;cursor:pointer">
      <input type="checkbox" value="${esc(q.id)}" style="margin-top:3px">
      <span><span class="badge" style="margin-right:6px">${esc(q.type)}</span>${esc(q.text)}</span>
    </label>`
    )
    .join('') || '<span class="tiny muted">No questions in this kind yet — add some in Question bank.</span>';
}

$('tKind').addEventListener('change', renderPool);

$('tplForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ids = Array.from($('tPool').querySelectorAll('input:checked')).map((i) => i.value);
  if (!ids.length) return toast('Pick at least one question');
  const data = await api('/api/admin/templates', {
    method: 'POST',
    body: JSON.stringify({
      name: $('tName').value,
      kind: $('tKind').value,
      code: $('tCode').value,
      prep_seconds: Number($('tPrep').value),
      answer_seconds: Number($('tAnswer').value),
      question_count: Number($('tCount').value),
      strict_mode: $('tStrict').value === '1',
      questionIds: ids
    })
  });
  toast('Created · invite code ' + data.code);
  $('tName').value = '';
  $('tCode').value = '';
  loadTemplates();
});

/* ---------------------------------------------------------------- rubric */

let RUBRIC_KIND = 'school';

async function loadRubric(kind) {
  if (kind) RUBRIC_KIND = kind;
  const data = await api('/api/admin/rubric?kind=' + encodeURIComponent(RUBRIC_KIND));
  RUBRIC = data.rubric || [];
  document.querySelectorAll('.kind-tab').forEach((b) => {
    const on = b.dataset.rkind === RUBRIC_KIND;
    b.classList.toggle('active', on);
    b.classList.toggle('ghost', !on);
  });
  $('rubricNote').textContent = RUBRIC_KIND === 'job'
    ? 'Editing the 求职面试 rubric (岗位匹配 30% / 成果与证据 30% by default).'
    : 'Editing the 升学面试 rubric.';
  renderRubric();
}

document.querySelectorAll('.kind-tab').forEach((b) => {
  b.addEventListener('click', () => loadRubric(b.dataset.rkind));
});

function renderRubric() {
  const box = $('rubricEditor');
  box.innerHTML = RUBRIC.map(
    (r, i) => `<div class="card flat" style="margin-bottom:12px" data-i="${i}">
      <div class="row" style="flex-wrap:wrap">
        <div class="field" style="width:200px;margin:0">
          <label>Dimension</label>
          <input data-f="name" value="${esc(r.name)}">
        </div>
        <div class="field" style="width:110px;margin:0">
          <label>Weight</label>
          <input data-f="weight" type="number" step="0.05" min="0" max="1" value="${r.weight}">
        </div>
        <button class="btn sm ghost" data-remove="${i}" type="button" style="margin-left:auto">Remove</button>
      </div>
      <div class="field" style="margin-top:12px"><label>Score 1 — what it looks like</label><textarea data-f="anchor1">${esc(r.anchor1 || '')}</textarea></div>
      <div class="field"><label>Score 3 — what it looks like</label><textarea data-f="anchor3">${esc(r.anchor3 || '')}</textarea></div>
      <div class="field" style="margin-bottom:0"><label>Score 5 — what it looks like</label><textarea data-f="anchor5">${esc(r.anchor5 || '')}</textarea></div>
    </div>`
  ).join('');

  box.querySelectorAll('[data-remove]').forEach((b) =>
    b.addEventListener('click', () => {
      RUBRIC.splice(Number(b.dataset.remove), 1);
      renderRubric();
    })
  );
}

$('saveRubric').addEventListener('click', async () => {
  const cards = $('rubricEditor').querySelectorAll('.card');
  const rubric = Array.from(cards).map((c) => {
    const get = (f) => c.querySelector(`[data-f="${f}"]`).value;
    return {
      name: get('name'),
      weight: Number(get('weight')),
      anchor1: get('anchor1'),
      anchor3: get('anchor3'),
      anchor5: get('anchor5')
    };
  });
  const sum = rubric.reduce((a, r) => a + r.weight, 0);
  if (Math.abs(sum - 1) > 0.001) {
    $('rubricNote').textContent = `Weights total ${sum.toFixed(2)} — must be 1.00`;
    return;
  }
  await api('/api/admin/rubric', { method: 'PUT', body: JSON.stringify({ kind: RUBRIC_KIND, rubric }) });
  $('rubricNote').textContent = 'Saved · ' + RUBRIC_KIND;
  toast('Rubric saved');
});

/* ------------------------------------------------------------- catalogue */

let CATALOG = { programmes: [], companies: [], templates: [] };

function tplOptions(kind, selected) {
  const head = `<option value="">${kind === 'job' ? '— 通用求职面试 —' : '— 通用升学面试 —'}</option>`;
  return (
    head +
    CATALOG.templates
      .filter((t) => (t.kind || 'school') === kind)
      .map((t) => `<option value="${esc(t.id)}"${t.id === selected ? ' selected' : ''}>${esc(t.name)}</option>`)
      .join('')
  );
}

async function loadCatalog() {
  const data = await api('/api/admin/catalog');
  CATALOG = { programmes: data.programmes || [], companies: data.companies || [], templates: data.templates || [] };

  const keepP = $('pTpl').value;
  $('pTpl').innerHTML = tplOptions('school', keepP);
  $('pTpl').value = keepP;
  const keepC = $('cTpl').value;
  $('cTpl').innerHTML = tplOptions('job', keepC);
  $('cTpl').value = keepC;

  const ptb = $('progTable').querySelector('tbody');
  ptb.innerHTML =
    CATALOG.programmes
      .map(
        (p) => `<tr>
          <td class="small">${esc(p.school)}</td>
          <td class="small">${esc(p.degree)}</td>
          <td class="small">${esc(p.name)}</td>
          <td><select data-tplprog="${esc(p.id)}">${tplOptions('school', p.template_id)}</select></td>
          <td><button class="btn sm ghost" data-delprog="${esc(p.id)}" type="button">Remove</button></td>
        </tr>`
      )
      .join('') || '<tr><td colspan="5" class="tiny muted">还没有录入学校项目</td></tr>';

  const ctb = $('compTable').querySelector('tbody');
  ctb.innerHTML =
    CATALOG.companies
      .map(
        (c) => `<tr>
          <td class="small">${esc(c.industry)}</td>
          <td class="small">${esc(c.name)}</td>
          <td><select data-tplcomp="${esc(c.id)}">${tplOptions('job', c.template_id)}</select></td>
          <td><button class="btn sm ghost" data-delcomp="${esc(c.id)}" type="button">Remove</button></td>
        </tr>`
      )
      .join('') || '<tr><td colspan="4" class="tiny muted">还没有录入行业公司</td></tr>';

  ptb.querySelectorAll('[data-delprog]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api('/api/admin/catalog/programmes/' + b.dataset.delprog, { method: 'DELETE' });
      toast('Programme removed');
      loadCatalog();
    })
  );
  ptb.querySelectorAll('[data-tplprog]').forEach((sel) =>
    sel.addEventListener('change', async () => {
      await api('/api/admin/catalog/programmes/' + sel.dataset.tplprog, {
        method: 'PUT',
        body: JSON.stringify({ template_id: sel.value })
      });
      toast('Template bound');
      loadCatalog();
    })
  );
  ctb.querySelectorAll('[data-delcomp]').forEach((b) =>
    b.addEventListener('click', async () => {
      await api('/api/admin/catalog/companies/' + b.dataset.delcomp, { method: 'DELETE' });
      toast('Company removed');
      loadCatalog();
    })
  );
  ctb.querySelectorAll('[data-tplcomp]').forEach((sel) =>
    sel.addEventListener('change', async () => {
      await api('/api/admin/catalog/companies/' + sel.dataset.tplcomp, {
        method: 'PUT',
        body: JSON.stringify({ template_id: sel.value })
      });
      toast('Template bound');
      loadCatalog();
    })
  );
}

$('progForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/catalog/programmes', {
      method: 'POST',
      body: JSON.stringify({
        school: $('pSchool').value.trim(),
        degree: $('pDegree').value.trim(),
        name: $('pName').value.trim(),
        template_id: $('pTpl').value
      })
    });
    toast('Programme added');
    e.target.reset();
    await loadCatalog();
  } catch (err) {
    toast(err.message);
  }
});

$('compForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/catalog/companies', {
      method: 'POST',
      body: JSON.stringify({
        industry: $('cIndustry').value.trim(),
        name: $('cName').value.trim(),
        template_id: $('cTpl').value
      })
    });
    toast('Company added');
    e.target.reset();
    await loadCatalog();
  } catch (err) {
    toast(err.message);
  }
});

/* ------------------------------------------------------------------ boot */

async function boot() {
  try {
    const me = await api('/api/admin/me');
    if (!me.admin) return showLogin();
    showApp();
    await Promise.all([loadSessions(), loadQuestions(), loadTemplates(), loadCatalog(), loadRubric()]);
  } catch {
    showLogin();
  }
}

boot();
