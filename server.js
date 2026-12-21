'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

loadEnv();

const { all, get, run, uid, now } = require('./src/db');
const { seed } = require('./src/seed');
const scoring = require('./src/scoring');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const VIDEO_DIR = path.join(DATA_DIR, 'videos');
const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change-me-please';
const MAX_UPLOAD = 300 * 1024 * 1024;

fs.mkdirSync(VIDEO_DIR, { recursive: true });
seed();

/* ------------------------------------------------------------------ utils */

function loadEnv() {
  const p = path.join(__dirname, '.env');
  if (!fs.existsSync(p)) return;
  const txt = fs.readFileSync(p, 'utf8');
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
}

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function fail(res, code, message) {
  json(res, code, { error: message });
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error('INVALID_JSON');
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function adminToken() {
  return crypto.createHash('sha256').update('admin:' + ADMIN_PASSWORD).digest('hex');
}

function isAdmin(req) {
  return parseCookies(req).admin === adminToken();
}

function requireAdmin(req, res) {
  if (!isAdmin(req)) {
    fail(res, 401, 'Unauthorized');
    return false;
  }
  return true;
}

/* ------------------------------------------------------------- questions */

function sessionQuestions(sessionId) {
  return all(
    `SELECT q.id, q.type, q.text, q.dimension, q.good_points, q.suggest_seconds, sq.position
     FROM session_questions sq JOIN questions q ON q.id = sq.question_id
     WHERE sq.session_id = ? ORDER BY sq.position`,
    sessionId
  );
}

function pickQuestions(template) {
  const pool = all(
    `SELECT q.id FROM template_questions tq JOIN questions q ON q.id = tq.question_id
     WHERE tq.template_id = ? AND q.active = 1 ORDER BY tq.position`,
    template.id
  ).map((r) => r.id);
  if (!pool.length) return [];
  const n = Math.min(template.question_count || 3, pool.length);
  if (pool.length <= n) return pool;
  const shuffled = pool.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, n);
}

/* ------------------------------------------------------------- rubric pick */

const KINDS = ['school', 'job'];

function normalizeKind(v) {
  const k = String(v || '').trim().toLowerCase();
  return KINDS.includes(k) ? k : 'school';
}

function rubricFor(kind) {
  const rows = all('SELECT * FROM rubric WHERE kind = ? ORDER BY position', normalizeKind(kind));
  if (rows.length) return rows;
  return all("SELECT * FROM rubric WHERE kind = 'school' ORDER BY position");
}

/* What the candidate applied for, as one readable line. */
function targetLabel(session) {
  if (session.programme_id) {
    const p = get('SELECT school, degree, name FROM programmes WHERE id = ?', session.programme_id);
    if (p) return [p.school, p.degree, p.name].filter(Boolean).join(' \u00b7 ');
  }
  if (session.company_id) {
    const c = get('SELECT industry, name FROM companies WHERE id = ?', session.company_id);
    if (c) return [c.industry, c.name].filter(Boolean).join(' \u00b7 ');
  }
  return (session.track === 'job' ? '\u901a\u7528 \u00b7 \u6c42\u804c' : '\u901a\u7528 \u00b7 \u5347\u5b66');
}

/* --------------------------------------------------------------- grading */

const scoringJobs = new Set();

async function scoreSession(sessionId) {
  if (scoringJobs.has(sessionId)) return;
  scoringJobs.add(sessionId);
  try {
    const session = get('SELECT * FROM sessions WHERE id = ?', sessionId);
    if (!session) return;
    const template = get('SELECT * FROM templates WHERE id = ?', session.template_id);
    const kind = normalizeKind(template.kind);
    const rubric = rubricFor(kind);
    const answers = all('SELECT * FROM answers WHERE session_id = ? ORDER BY position', sessionId);

    for (const a of answers) {
      const q = get('SELECT * FROM questions WHERE id = ?', a.question_id);
      if (!q) continue;
      const duration = Number(a.duration || 0);
      let buffer = null;
      try {
        if (a.video_file) {
          buffer = await fsp.readFile(path.join(VIDEO_DIR, a.video_file));
        }
      } catch {
        buffer = null;
      }

      let result;
      try {
        result = await scoring.evaluate({
          question: q,
          rubric,
          buffer,
          mime: a.mime,
          filename: a.video_file || 'answer.webm',
          duration,
          answerSeconds: template.answer_seconds,
          kind
        });
      } catch (err) {
        console.error('[scoring] failed for answer', a.id, err.message);
        run('UPDATE answers SET asr_status = ? WHERE id = ?', 'error', a.id);
        continue;
      }

      run(
        'UPDATE answers SET transcript = ?, asr_status = ?, metrics = ? WHERE id = ?',
        result.transcript || null,
        result.asrStatus || 'skipped',
        JSON.stringify(result.metrics || {}),
        a.id
      );

      let total = 0;
      for (const d of result.dimensions) {
        const r = rubric.find((x) => x.name === d.name);
        total += d.score * 5 * (r ? r.weight : 1 / rubric.length);
        run(
          `INSERT INTO scores (id, answer_id, dimension, ai_score, ai_reason, updated_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(answer_id, dimension) DO UPDATE SET
             ai_score = excluded.ai_score,
             ai_reason = excluded.ai_reason,
             updated_at = excluded.updated_at`,
          uid(10), a.id, d.name, d.score, d.reason || '', now()
        );
      }
      const percent = Math.round((total / 20) * 1000) / 10;
      run(
        `INSERT INTO answer_summaries (answer_id, total, percent, skeleton, flags, model, created_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(answer_id) DO UPDATE SET
           total = excluded.total, percent = excluded.percent, skeleton = excluded.skeleton,
           flags = excluded.flags, model = excluded.model, created_at = excluded.created_at`,
        a.id, Math.round(total * 10) / 10, percent, result.skeleton || '',
        JSON.stringify(result.flags || {}), result.model || 'unknown', now()
      );
    }

    run('UPDATE sessions SET status = ?, finished_at = COALESCE(finished_at, ?) WHERE id = ?', 'scored', now(), sessionId);
  } catch (err) {
    console.error('[scoring] session failed', sessionId, err);
    run('UPDATE sessions SET status = ? WHERE id = ?', 'scoring_failed', sessionId);
  } finally {
    scoringJobs.delete(sessionId);
  }
}

/* ---------------------------------------------------------------- report */

function buildReport(sessionId) {
  const session = get('SELECT * FROM sessions WHERE id = ?', sessionId);
  if (!session) return null;
  const template = get('SELECT * FROM templates WHERE id = ?', session.template_id);
  const kind = normalizeKind(template.kind);
  const rubric = rubricFor(kind).map((r) => ({ name: r.name, weight: r.weight }));
  const answers = all('SELECT * FROM answers WHERE session_id = ? ORDER BY position', sessionId);

  const items = answers.map((a) => {
    const q = get('SELECT * FROM questions WHERE id = ?', a.question_id) || { text: '', type: '' };
    const sc = all('SELECT * FROM scores WHERE answer_id = ?', a.id).sort((x, y) => {
      const ix = rubric.findIndex((r) => r.name === x.dimension);
      const iy = rubric.findIndex((r) => r.name === y.dimension);
      return ix - iy;
    });
    const summary = get('SELECT * FROM answer_summaries WHERE answer_id = ?', a.id);
    return {
      answerId: a.id,
      position: a.position,
      questionId: q.id,
      question: q.text,
      type: q.type,
      duration: a.duration,
      interrupted: !!a.interrupted,
      videoUrl: a.video_file ? `/api/media/${sessionId}/${a.video_file}` : null,
      transcript: a.transcript || '',
      asrStatus: a.asr_status,
      metrics: a.metrics ? safeParse(a.metrics) : {},
      summary: summary
        ? {
            total: summary.total,
            percent: summary.percent,
            skeleton: summary.skeleton,
            flags: safeParse(summary.flags),
            model: summary.model
          }
        : null,
      scores: sc.map((s) => ({
        dimension: s.dimension,
        aiScore: s.ai_score,
        aiReason: s.ai_reason,
        humanScore: s.human_score,
        humanComment: s.human_comment
      }))
    };
  });

  const dims = rubric.map((r) => {
    const aiVals = items.map((i) => (i.scores.find((s) => s.dimension === r.name) || {}).aiScore).filter((v) => typeof v === 'number');
    const hVals = items.map((i) => (i.scores.find((s) => s.dimension === r.name) || {}).humanScore).filter((v) => typeof v === 'number');
    return {
      name: r.name,
      weight: r.weight,
      aiAvg: aiVals.length ? avg(aiVals) : null,
      humanAvg: hVals.length ? avg(hVals) : null
    };
  });

  const aiPercents = items.map((i) => (i.summary ? i.summary.percent : null)).filter((v) => typeof v === 'number');
  const humanTotals = items.map((i) => humanPercent(i, rubric)).filter((v) => typeof v === 'number');

  return {
    session: {
      id: session.id,
      studentName: session.student_name,
      studentNo: session.student_no,
      status: session.status,
      startedAt: session.started_at,
      finishedAt: session.finished_at,
      templateName: template ? template.name : '',
      kind
    },
    rubric: dims,
    answers: items,
    totals: {
      aiPercent: aiPercents.length ? avg(aiPercents) : null,
      humanPercent: humanTotals.length ? avg(humanTotals) : null
    }
  };
}

function humanPercent(item, rubric) {
  let total = 0;
  let counted = 0;
  for (const r of rubric) {
    const s = item.scores.find((x) => x.dimension === r.name);
    if (s && typeof s.humanScore === 'number') {
      total += s.humanScore * 5 * r.weight;
      counted++;
    }
  }
  if (!counted) return null;
  return Math.round((total / 20) * 1000) / 10;
}

function avg(list) {
  return Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10;
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

/* ------------------------------------------------------------------ http */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};

async function serveStatic(res, filePath) {
  try {
    const buf = await fsp.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': 'no-cache'
    });
    res.end(buf);
    return true;
  } catch {
    return false;
  }
}

function serveMedia(req, res, sessionId, fileName) {
  const safe = path.basename(fileName);
  const filePath = path.join(VIDEO_DIR, safe);
  if (!filePath.startsWith(VIDEO_DIR) || !fs.existsSync(filePath)) return fail(res, 404, 'Not found');

  const stat = fs.statSync(filePath);
  const ext = path.extname(safe).toLowerCase();
  const stored = get('SELECT mime FROM answers WHERE video_file = ?', safe);
  const type = (stored && stored.mime) || (ext === '.mp4' ? 'video/mp4' : 'video/webm');
  const range = req.headers.range;

  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? parseInt(m[1], 10) : 0;
    const end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes'
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes'
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  try {
    if (p.startsWith('/api/')) return await handleApi(req, res, url);

    // static
    const map = {
      '/': 'index.html',
      '/interview': 'interview.html',
      '/result': 'result.html',
      '/admin': 'admin.html'
    };
    if (map[p]) return void (await serveStatic(res, path.join(PUBLIC_DIR, map[p])));

    const candidate = path.join(PUBLIC_DIR, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (candidate.startsWith(PUBLIC_DIR) && (await serveStatic(res, candidate))) return;
    return void (await serveStatic(res, path.join(PUBLIC_DIR, '404.html')));
  } catch (err) {
    console.error('[http]', err);
    if (!res.headersSent) fail(res, 500, 'Server error');
  }
});

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/health') {
    return json(res, 200, {
      ok: true,
      asr: scoring.asrEnabled,
      llm: scoring.llmEnabled,
      time: now()
    });
  }

  /* ---------------- student: what can I apply for ---------------- */
  if (p === '/api/catalog' && method === 'GET') {
    const schools = [];
    for (const r of all('SELECT id, school, degree, name FROM programmes WHERE active = 1 ORDER BY school, degree, name')) {
      let s = schools.find((x) => x.school === r.school);
      if (!s) schools.push((s = { school: r.school, degrees: [] }));
      let d = s.degrees.find((x) => x.degree === r.degree);
      if (!d) s.degrees.push((d = { degree: r.degree, programmes: [] }));
      d.programmes.push({ id: r.id, name: r.name });
    }
    const industries = [];
    for (const c of all('SELECT id, industry, name FROM companies WHERE active = 1 ORDER BY industry, name')) {
      let i = industries.find((x) => x.industry === c.industry);
      if (!i) industries.push((i = { industry: c.industry, companies: [] }));
      i.companies.push({ id: c.id, name: c.name });
    }
    return json(res, 200, { schools, industries });
  }

  /* ---------------- student: start ---------------- */
  if (p === '/api/sessions' && method === 'POST') {
    const body = await readJson(req);
    const rawCode = String(body.code || '').trim().toUpperCase();
    const name = String(body.name || '').trim();
    const studentNo = String(body.studentNo || '').trim();
    if (!name || !studentNo) return fail(res, 400, 'name and studentNo are required');

    // The candidate picks what they are applying for. A catalogued programme or company
    // owns a template; anything else (or 通用) lands in that kind's general room, so the
    // door never blocks and never guesses wrong.
    const programmeId = String(body.programmeId || '').trim();
    const companyId = String(body.companyId || '').trim();
    const programme = programmeId ? get('SELECT * FROM programmes WHERE id = ? AND active = 1', programmeId) : null;
    const company = companyId ? get('SELECT * FROM companies WHERE id = ? AND active = 1', companyId) : null;
    const track = company ? 'job' : programme ? 'school' : body.track === 'job' ? 'job' : 'school';

    let template = null;
    for (const owner of [programme, company]) {
      if (owner && owner.template_id) {
        template = get('SELECT * FROM templates WHERE id = ?', owner.template_id);
        if (template) break;
      }
    }
    // Legacy invite codes still resolve, so old links and the test suite keep working.
    if (!template && rawCode) template = get('SELECT * FROM templates WHERE UPPER(code) = ?', rawCode);
    if (!template) {
      const generalCode = track === 'job' ? 'CAREER2026' : 'SCHOOL';
      template =
        get('SELECT * FROM templates WHERE UPPER(code) = ?', generalCode) ||
        get('SELECT * FROM templates WHERE kind = ? ORDER BY created_at LIMIT 1', track);
    }
    if (!template) {
      return fail(
        res,
        404,
        rawCode
          ? `Invite code "${rawCode}" does not exist, and no general room is configured yet.`
          : 'No interview template has been configured yet.'
      );
    }

    const qIds = pickQuestions(template);
    if (!qIds.length) return fail(res, 400, 'This template has no active questions yet.');

    const sessionId = uid(16);
    run(
      `INSERT INTO sessions (id, template_id, student_name, student_no, status, started_at, track, programme_id, company_id)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      sessionId, template.id, name, studentNo, 'in_progress', now(), track,
      programme ? programme.id : null, company ? company.id : null
    );
    qIds.forEach((qid, i) => {
      run('INSERT INTO session_questions (session_id, question_id, position) VALUES (?,?,?)', sessionId, qid, i);
    });

    return json(res, 201, {
      sessionId,
      target: programme
        ? [programme.school, programme.degree, programme.name].filter(Boolean).join(' \u00b7 ')
        : company
          ? [company.industry, company.name].filter(Boolean).join(' \u00b7 ')
          : track === 'job'
            ? '\u901a\u7528 \u00b7 \u6c42\u804c'
            : '\u901a\u7528 \u00b7 \u5347\u5b66',
      template: {
        id: template.id,
        name: template.name,
        kind: normalizeKind(template.kind),
        prepSeconds: template.prep_seconds,
        answerSeconds: template.answer_seconds,
        questionCount: qIds.length,
        allowRetry: !!template.allow_retry,
        strictMode: !!template.strict_mode
      },
      questions: sessionQuestions(sessionId).map((q) => ({ id: q.id, text: q.text, type: q.type }))
    });
  }

  /* ---------------- student: session info ---------------- */
  let m = p.match(/^\/api\/sessions\/([\w-]+)$/);
  if (m && method === 'GET') {
    const session = get('SELECT * FROM sessions WHERE id = ?', m[1]);
    if (!session) return fail(res, 404, 'Session not found');
    const template = get('SELECT * FROM templates WHERE id = ?', session.template_id);
    const answers = all('SELECT position, interrupted FROM answers WHERE session_id = ?', m[1]);
    return json(res, 200, {
      session: {
        id: session.id,
        status: session.status,
        studentName: session.student_name
      },
      template: {
        name: template.name,
        kind: normalizeKind(template.kind),
        prepSeconds: template.prep_seconds,
        answerSeconds: template.answer_seconds
      },
      answered: answers.map((a) => a.position)
    });
  }

  /* ---------------- student: upload one answer ---------------- */
  m = p.match(/^\/api\/sessions\/([\w-]+)\/answers\/(\d+)$/);
  if (m && method === 'POST') {
    const sessionId = m[1];
    const position = Number(m[2]);
    const session = get('SELECT * FROM sessions WHERE id = ?', sessionId);
    if (!session) return fail(res, 404, 'Session not found');
    if (session.status !== 'in_progress') return fail(res, 409, 'Session is closed');

    const sq = get('SELECT * FROM session_questions WHERE session_id = ? AND position = ?', sessionId, position);
    if (!sq) return fail(res, 400, 'Invalid question position');

    const existing = get('SELECT id FROM answers WHERE session_id = ? AND position = ?', sessionId, position);
    if (existing) return fail(res, 409, 'Answer already submitted');

    const mime = String(req.headers['content-type'] || 'video/webm').split(';')[0];
    const duration = Number(req.headers['x-duration'] || 0);
    const interrupted = String(req.headers['x-interrupted'] || '0') === '1' ? 1 : 0;
    const ext = mime.includes('mp4') ? '.mp4' : '.webm';
    const fileName = `${sessionId}-${position}${ext}`;
    const full = path.join(VIDEO_DIR, fileName);

    const buf = await readBody(req, MAX_UPLOAD);
    if (!buf.length) return fail(res, 400, 'Empty upload');
    await fsp.writeFile(full, buf);

    run(
      `INSERT INTO answers (id, session_id, question_id, position, video_file, mime, duration, bytes, interrupted, asr_status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      uid(12), sessionId, sq.question_id, position, fileName, mime, duration, buf.length, interrupted, 'pending', now()
    );

    return json(res, 201, { ok: true, bytes: buf.length });
  }

  /* ---------------- student: finish ---------------- */
  m = p.match(/^\/api\/sessions\/([\w-]+)\/finish$/);
  if (m && method === 'POST') {
    const sessionId = m[1];
    const session = get('SELECT * FROM sessions WHERE id = ?', sessionId);
    if (!session) return fail(res, 404, 'Session not found');

    const total = get('SELECT COUNT(*) AS c FROM session_questions WHERE session_id = ?', sessionId).c;
    const done = get('SELECT COUNT(*) AS c FROM answers WHERE session_id = ?', sessionId).c;

    run('UPDATE sessions SET status = ?, finished_at = ? WHERE id = ?', 'scoring', now(), sessionId);
    setTimeout(() => scoreSession(sessionId), 10);

    return json(res, 202, { ok: true, answered: done, total, status: 'scoring' });
  }

  /* ---------------- student: report ---------------- */
  m = p.match(/^\/api\/sessions\/([\w-]+)\/report$/);
  if (m && method === 'GET') {
    const session = get('SELECT * FROM sessions WHERE id = ?', m[1]);
    if (!session) return fail(res, 404, 'Session not found');
    if (session.status === 'in_progress') return json(res, 200, { status: 'in_progress', ready: false });
    if (session.status === 'scoring') return json(res, 200, { status: 'scoring', ready: false });
    const report = buildReport(m[1]);
    return json(res, 200, { status: session.status, ready: true, report });
  }

  /* ---------------- media ---------------- */
  m = p.match(/^\/api\/media\/([\w-]+)\/([\w.\-]+)$/);
  if (m && method === 'GET') return serveMedia(req, res, m[1], m[2]);

  /* ---------------- admin auth ---------------- */
  if (p === '/api/admin/login' && method === 'POST') {
    const body = await readJson(req);
    if (String(body.password || '') !== ADMIN_PASSWORD) return fail(res, 401, 'Wrong password');
    res.setHeader('Set-Cookie', `admin=${adminToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/admin/logout' && method === 'POST') {
    res.setHeader('Set-Cookie', 'admin=; Path=/; HttpOnly; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if (p === '/api/admin/me' && method === 'GET') {
    return json(res, 200, { admin: isAdmin(req) });
  }

  /* ---------------- admin: rubric ---------------- */
  if (p === '/api/admin/rubric' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const kind = normalizeKind(url.searchParams.get('kind'));
    return json(res, 200, { kind, rubric: rubricFor(kind) });
  }
  if (p === '/api/admin/rubric' && method === 'PUT') {
    if (!requireAdmin(req, res)) return;
    const body = await readJson(req);
    const kind = normalizeKind(body.kind);
    const rows = Array.isArray(body.rubric) ? body.rubric : [];
    if (!rows.length) return fail(res, 400, 'rubric must contain at least one dimension');
    const sum = rows.reduce((a, r) => a + Number(r.weight || 0), 0);
    if (Math.abs(sum - 1) > 0.001) return fail(res, 400, 'Weights must add up to 1.0');

    run('DELETE FROM rubric WHERE kind = ?', kind);
    rows.forEach((r, i) => {
      run(
        'INSERT INTO rubric (id, name, weight, anchor1, anchor3, anchor5, position, kind) VALUES (?,?,?,?,?,?,?,?)',
        uid(8), String(r.name), Number(r.weight), r.anchor1 || '', r.anchor3 || '', r.anchor5 || '', i, kind
      );
    });
    return json(res, 200, { ok: true, kind });
  }

  /* ---------------- admin: questions ---------------- */
  if (p === '/api/admin/questions' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const kind = url.searchParams.get('kind');
    return json(res, 200, {
      questions: kind
        ? all('SELECT * FROM questions WHERE kind = ? AND active = 1 ORDER BY type, created_at', normalizeKind(kind))
        : all('SELECT * FROM questions WHERE active = 1 ORDER BY kind, type, created_at')
    });
  }
  if (p === '/api/admin/questions' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const b = await readJson(req);
    if (!b.text) return fail(res, 400, 'text is required');
    const id = uid(8);
    run(
      'INSERT INTO questions (id, type, text, dimension, good_points, suggest_seconds, active, created_at, kind) VALUES (?,?,?,?,?,?,?,?,?)',
      id, b.type || 'behavioral', b.text, b.dimension || '', b.good_points || '',
      Number(b.suggest_seconds || 90), 1, now(), normalizeKind(b.kind)
    );
    return json(res, 201, { ok: true, id });
  }
  m = p.match(/^\/api\/admin\/questions\/([\w-]+)$/);
  if (m && (method === 'PUT' || method === 'DELETE')) {
    if (!requireAdmin(req, res)) return;
    if (method === 'DELETE') {
      run('UPDATE questions SET active = 0 WHERE id = ?', m[1]);
      return json(res, 200, { ok: true });
    }
    const b = await readJson(req);
    run(
      'UPDATE questions SET type = COALESCE(?, type), text = COALESCE(?, text), dimension = COALESCE(?, dimension), good_points = COALESCE(?, good_points), suggest_seconds = COALESCE(?, suggest_seconds), kind = COALESCE(?, kind) WHERE id = ?',
      b.type ?? null, b.text ?? null, b.dimension ?? null, b.good_points ?? null,
      b.suggest_seconds != null ? Number(b.suggest_seconds) : null,
      b.kind ? normalizeKind(b.kind) : null, m[1]
    );
    return json(res, 200, { ok: true });
  }
  if (p === '/api/admin/questions/import' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const b = await readJson(req, 5 * 1024 * 1024);
    const rows = Array.isArray(b.rows) ? b.rows : [];
    const fallbackKind = normalizeKind(b.kind);
    let added = 0;
    for (const r of rows) {
      const text = String(r.text || r['题目'] || '').trim();
      if (!text) continue;
      run(
        'INSERT INTO questions (id, type, text, dimension, good_points, suggest_seconds, active, created_at, kind) VALUES (?,?,?,?,?,?,?,?,?)',
        uid(8),
        String(r.type || r['题型'] || 'behavioral'),
        text,
        String(r.dimension || r['考察维度'] || ''),
        String(r.good_points || r['好答案要点'] || ''),
        Number(r.suggest_seconds || r['建议时长'] || 90),
        1, now(), r.kind ? normalizeKind(r.kind) : fallbackKind
      );
      added++;
    }
    return json(res, 200, { ok: true, added });
  }

  /* ---------------- admin: catalogue (what candidates can pick) ---------------- */
  if (p === '/api/admin/catalog' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, {
      programmes: all(
        `SELECT p.*, t.name AS template_name, t.kind AS template_kind
           FROM programmes p LEFT JOIN templates t ON t.id = p.template_id
          ORDER BY p.school, p.degree, p.name`
      ),
      companies: all(
        `SELECT c.*, t.name AS template_name, t.kind AS template_kind
           FROM companies c LEFT JOIN templates t ON t.id = c.template_id
          ORDER BY c.industry, c.name`
      ),
      templates: all('SELECT id, name, code, kind, lock_pool FROM templates ORDER BY kind, name')
    });
  }
  if (p === '/api/admin/catalog/programmes' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const b = await readJson(req);
    const school = String(b.school || '').trim();
    const degree = String(b.degree || '').trim();
    const name = String(b.name || '').trim();
    if (!school || !degree || !name) return fail(res, 400, 'school, degree and name are required');
    if (get('SELECT id FROM programmes WHERE school = ? AND degree = ? AND name = ?', school, degree, name)) {
      return fail(res, 409, 'That programme is already in the list');
    }
    const id = uid(8);
    run(
      'INSERT INTO programmes (id, school, degree, name, template_id, active, created_at) VALUES (?,?,?,?,?,1,?)',
      id, school, degree, name, String(b.template_id || '').trim() || null, now()
    );
    return json(res, 201, { ok: true, id });
  }
  if (p === '/api/admin/catalog/companies' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const b = await readJson(req);
    const industry = String(b.industry || '').trim();
    const name = String(b.name || '').trim();
    if (!industry || !name) return fail(res, 400, 'industry and name are required');
    if (get('SELECT id FROM companies WHERE industry = ? AND name = ?', industry, name)) {
      return fail(res, 409, 'That company is already in the list');
    }
    const id = uid(8);
    run(
      'INSERT INTO companies (id, industry, name, template_id, active, created_at) VALUES (?,?,?,?,1,?)',
      id, industry, name, String(b.template_id || '').trim() || null, now()
    );
    return json(res, 201, { ok: true, id });
  }
  m = p.match(/^\/api\/admin\/catalog\/(programmes|companies)\/([\w-]+)$/);
  if (m && method === 'DELETE') {
    if (!requireAdmin(req, res)) return;
    const table = m[1] === 'programmes' ? 'programmes' : 'companies';
    run(`UPDATE ${table} SET active = 0 WHERE id = ?`, m[2]);
    return json(res, 200, { ok: true });
  }
  m = p.match(/^\/api\/admin\/catalog\/(programmes|companies)\/([\w-]+)$/);
  if (m && method === 'PUT') {
    if (!requireAdmin(req, res)) return;
    const table = m[1] === 'programmes' ? 'programmes' : 'companies';
    const b = await readJson(req);
    run(`UPDATE ${table} SET template_id = ? WHERE id = ?`, String(b.template_id || '').trim() || null, m[2]);
    return json(res, 200, { ok: true });
  }

  /* ---------------- admin: templates ---------------- */
  if (p === '/api/admin/templates' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const tpls = all('SELECT * FROM templates ORDER BY created_at DESC');
    return json(res, 200, {
      templates: tpls.map((t) => ({
        ...t,
        questionIds: all('SELECT question_id FROM template_questions WHERE template_id = ? ORDER BY position', t.id).map((r) => r.question_id)
      }))
    });
  }
  if (p === '/api/admin/templates' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const b = await readJson(req);
    if (!b.name) return fail(res, 400, 'name is required');
    const code = String(b.code || '').trim().toUpperCase() || ('T' + uid(5).toUpperCase());
    if (get('SELECT id FROM templates WHERE UPPER(code) = ?', code)) return fail(res, 400, 'Invite code already exists');
    const id = uid(8);
    run(
      'INSERT INTO templates (id, name, prep_seconds, answer_seconds, question_count, allow_retry, strict_mode, code, created_at, kind) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, b.name, Number(b.prep_seconds || 30), Number(b.answer_seconds || 90),
      Number(b.question_count || 3), b.allow_retry ? 1 : 0, b.strict_mode === false ? 0 : 1, code, now(),
      normalizeKind(b.kind)
    );
    const ids = Array.isArray(b.questionIds) ? b.questionIds : [];
    ids.forEach((qid, i) => {
      run('INSERT INTO template_questions (template_id, question_id, position) VALUES (?,?,?)', id, qid, i);
    });
    return json(res, 201, { ok: true, id, code });
  }

  /* ---------------- admin: sessions ---------------- */
  if (p === '/api/admin/sessions' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const tplId = url.searchParams.get('template');
    const rows = tplId
      ? all('SELECT * FROM sessions WHERE template_id = ? ORDER BY started_at DESC', tplId)
      : all('SELECT * FROM sessions ORDER BY started_at DESC');

    const list = rows.map((s) => {
      const rep = buildReport(s.id);
      return {
        id: s.id,
        studentName: s.student_name,
        studentNo: s.student_no,
        status: s.status,
        startedAt: s.started_at,
        track: s.track || 'school',
        target: targetLabel(s),
        templateName: rep ? rep.session.templateName : '',
        kind: rep ? rep.session.kind : 'school',
        aiPercent: rep ? rep.totals.aiPercent : null,
        humanPercent: rep ? rep.totals.humanPercent : null,
        answered: rep ? rep.answers.length : 0
      };
    });
    return json(res, 200, { sessions: list });
  }

  m = p.match(/^\/api\/admin\/sessions\/([\w-]+)$/);
  if (m && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const rep = buildReport(m[1]);
    if (!rep) return fail(res, 404, 'Session not found');
    return json(res, 200, rep);
  }

  m = p.match(/^\/api\/admin\/sessions\/([\w-]+)\/rescore$/);
  if (m && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    run('UPDATE sessions SET status = ? WHERE id = ?', 'scoring', m[1]);
    setTimeout(() => scoreSession(m[1]), 10);
    return json(res, 202, { ok: true });
  }

  /* ---------------- admin: human scoring ---------------- */
  if (p === '/api/admin/scores' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const b = await readJson(req);
    const answerId = String(b.answerId || '');
    const dimension = String(b.dimension || '');
    let human = b.humanScore;
    human = human === null || human === undefined || human === '' ? null : Number(human);
    if (!answerId || !dimension) return fail(res, 400, 'answerId and dimension are required');
    if (human !== null && (!Number.isFinite(human) || human < 1 || human > 5)) {
      return fail(res, 400, 'humanScore must be between 1 and 5');
    }
    run(
      `UPDATE scores SET human_score = ?, human_comment = ?, updated_at = ? WHERE answer_id = ? AND dimension = ?`,
      human, b.humanComment ? String(b.humanComment) : null, now(), answerId, dimension
    );
    return json(res, 200, { ok: true });
  }

  /* ---------------- admin: export ---------------- */
  if (p === '/api/admin/export.csv' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    // Union of every dimension across interview kinds, so one file can hold both
    // school and job sessions without dropping columns.
    const dims = [];
    for (const r of all('SELECT name FROM rubric ORDER BY kind, position')) {
      if (!dims.includes(r.name)) dims.push(r.name);
    }
    const rows = all('SELECT * FROM sessions ORDER BY started_at DESC');
    const header = [
      'student_no', 'student_name', 'target', 'track', 'template', 'template_kind', 'status', 'started_at',
      'position', 'question', 'duration_s', 'interrupted',
      'ai_total', 'ai_percent', 'human_percent',
      ...dims.flatMap((d) => [`ai_${d}`, `human_${d}`]),
      'skeleton'
    ];
    const lines = [header.join(',')];
    for (const s of rows) {
      const rep = buildReport(s.id);
      if (!rep) continue;
      for (const a of rep.answers) {
        const cells = [
          s.student_no, s.student_name, targetLabel(s), s.track || 'school',
          rep.session.templateName, rep.session.kind, s.status, s.started_at,
          a.position, a.question, a.duration, a.interrupted ? 1 : 0,
          a.summary ? a.summary.total : '', a.summary ? a.summary.percent : '', humanPercent(a, rep.rubric),
          ...dims.flatMap((d) => {
            const sc = a.scores.find((x) => x.dimension === d) || {};
            return [sc.aiScore ?? '', sc.humanScore ?? ''];
          }),
          a.summary ? a.summary.skeleton : ''
        ];
        lines.push(cells.map(csvCell).join(','));
      }
    }
    const body = '\ufeff' + lines.join('\r\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="mock-interview-${Date.now()}.csv"`,
      'Content-Length': Buffer.byteLength(body)
    });
    return res.end(body);
  }

  return fail(res, 404, 'Unknown endpoint');
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

server.listen(PORT, () => {
  console.log(`\n  AI Mock Interview running at http://localhost:${PORT}`);
  console.log(`  Admin console:  http://localhost:${PORT}/admin`);
  console.log(`  ASR: ${scoring.asrEnabled ? 'configured' : 'DEMO MODE'} | LLM: ${scoring.llmEnabled ? 'configured' : 'DEMO MODE'}\n`);
});
