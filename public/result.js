'use strict';

const params = new URLSearchParams(location.search);
const sessionId =
  params.get('id') ||
  (() => {
    try {
      return JSON.parse(sessionStorage.getItem('mi_session') || '{}').sessionId || '';
    } catch {
      return '';
    }
  })();

const $ = (id) => document.getElementById(id);

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 3200);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

async function poll(tries = 0) {
  if (!sessionId) {
    $('loadNote').textContent = 'No session id in the address. Start a new session from the home page.';
    return;
  }
  try {
    const res = await fetch(`/api/sessions/${sessionId}/report`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Report unavailable');

    if (!data.ready) {
      if (data.status === 'in_progress') {
        $('loadNote').textContent = 'This session has not been submitted yet.';
        return;
      }
      if (tries > 90) {
        $('loadNote').textContent = 'Scoring is taking longer than expected. Refresh in a minute.';
        return;
      }
      setTimeout(() => poll(tries + 1), 2000);
      return;
    }
    render(data.report);
  } catch (err) {
    $('loadNote').textContent = err.message;
  }
}

function render(rep) {
  $('loading').classList.add('hide');
  $('report').classList.remove('hide');

  const ai = rep.totals.aiPercent;
  const human = rep.totals.humanPercent;
  const shown = typeof ai === 'number' ? ai : 0;

  $('gauge').style.setProperty('--p', String(Math.min(1, shown / 100)));
  $('scoreVal').textContent = typeof ai === 'number' ? Math.round(ai) : '\u2014';
  $('scoreLabel').textContent = typeof human === 'number' ? `AI ${Math.round(ai)} \u00b7 human ${Math.round(human)}` : 'AI score';

  $('whoTitle').textContent = rep.session.studentName || 'Candidate';
  $('whoSub').textContent = `${rep.session.templateName} \u00b7 ${rep.answers.length} answers \u00b7 ${
    rep.session.finishedAt ? new Date(rep.session.finishedAt).toLocaleString() : ''
  }`;

  const dims = $('dims');
  dims.innerHTML = '';
  let model = '';
  rep.rubric.forEach((d) => {
    const v = typeof d.aiAvg === 'number' ? d.aiAvg : 0;
    const h = typeof d.humanAvg === 'number' ? d.humanAvg : null;
    const row = document.createElement('div');
    row.className = 'dim-row';
    row.innerHTML = `
      <span>${esc(d.name)} <span class="tiny muted">${Math.round(d.weight * 100)}%</span></span>
      <div class="bar"><i style="width:${(v / 5) * 100}%"></i></div>
      <span class="num" style="text-align:right">${v ? v.toFixed(1) : '\u2014'}${h ? ' / ' + h.toFixed(1) : ''}</span>`;
    dims.appendChild(row);
  });

  const first = rep.answers.find((a) => a.summary && a.summary.model);
  if (first) model = first.summary.model;
  $('modelNote').textContent =
    model === 'demo'
      ? 'Demo mode: no ASR/LLM key configured, so these scores are heuristic placeholders. Add keys in .env for real assessment.'
      : model
      ? `Scored by ${model}. Reviewers can override any dimension.`
      : '';

  const items = $('items');
  items.innerHTML = '';
  let flags = { overtime: 0, too_short: 0, interrupted: 0 };

  rep.answers.forEach((a) => {
    const s = a.summary || {};
    const f = s.flags || {};
    if (f.overtime) flags.overtime++;
    if (f.too_short) flags.too_short++;
    if (a.interrupted) flags.interrupted++;

    const badges = [];
    if (a.interrupted) badges.push('<span class="badge bad">interrupted</span>');
    if (f.overtime) badges.push('<span class="badge warn">over time</span>');
    if (f.too_short) badges.push('<span class="badge warn">too short</span>');
    if (a.asrStatus === 'failed') badges.push('<span class="badge bad">transcription failed</span>');
    if (!a.transcript) badges.push('<span class="badge warn">no transcript</span>');

    const rows = (a.scores || [])
      .map(
        (sc) => `
        <tr>
          <td>${esc(sc.dimension)}</td>
          <td class="num" style="width:64px">${sc.aiScore != null ? sc.aiScore : '\u2014'} / 5</td>
          <td class="num" style="width:78px">${sc.humanScore != null ? sc.humanScore + ' / 5' : '\u2014'}</td>
          <td class="small muted">${esc(sc.aiReason || '')}</td>
        </tr>`
      )
      .join('');

    const el = document.createElement('div');
    el.className = 'qa';
    el.innerHTML = `
      <div class="qa-head">
        <div>
          <div class="eyebrow" style="margin-bottom:6px">Q${a.position + 1} \u00b7 ${esc(a.type)}</div>
          <div style="font-weight:600;font-size:15px">${esc(a.question)}</div>
          <div class="tiny muted" style="margin-top:8px">
            ${Number(a.duration || 0).toFixed(0)}s \u00b7 ${a.metrics && a.metrics.words ? a.metrics.words + ' words' : 'no transcript'}
            ${a.metrics && a.metrics.wpm ? ' \u00b7 ' + a.metrics.wpm + ' wpm' : ''}
            ${a.metrics && a.metrics.fillers ? ' \u00b7 ' + a.metrics.fillers + ' fillers' : ''}
          </div>
        </div>
        <div style="text-align:right">
          <div style="font-size:26px;font-weight:700;letter-spacing:-.02em">${s.percent != null ? Math.round(s.percent) : '\u2014'}</div>
          <div class="tiny muted">score</div>
        </div>
      </div>
      <div class="qa-body">
        <div>
          ${a.videoUrl ? `<video controls preload="metadata" src="${esc(a.videoUrl)}"></video>` : '<p class="small muted">No recording stored.</p>'}
          <div class="row" style="margin-top:10px;flex-wrap:wrap;gap:6px">${badges.join('')}</div>
        </div>
        <div>
          <table style="margin-bottom:14px">
            <thead><tr><th>Dimension</th><th>AI</th><th>Human</th><th>Evidence</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
          ${s.skeleton ? `<div class="skeleton"><b style="display:block;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#8e99ad;margin-bottom:6px">Rebuild it like this</b>${esc(s.skeleton)}</div>` : ''}
        </div>
      </div>`;
    items.appendChild(el);
  });

  const parts = [];
  if (flags.interrupted) parts.push(`${flags.interrupted} interrupted`);
  if (flags.overtime) parts.push(`${flags.overtime} over time`);
  if (flags.too_short) parts.push(`${flags.too_short} too short`);
  $('flagSummary').textContent = parts.join(' \u00b7 ');
}

poll();
