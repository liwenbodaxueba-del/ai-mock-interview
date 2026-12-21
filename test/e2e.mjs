/**
 * End-to-end smoke test.
 *  1. create a session
 *  2. upload one fake recording per question
 *  3. finish and wait for scoring
 *  4. verify report shape
 *  5. sign in as admin, write a human score, read it back
 *  6. export CSV
 *
 * Run: BASE=http://localhost:3000 node test/e2e.mjs
 */

const BASE = process.env.BASE || 'http://localhost:3000';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change-me-please';
const CODE = process.env.INVITE_CODE || 'NUS2027';
const CODE_JOB = process.env.JOB_INVITE_CODE || 'CAREER2026';

let failures = 0;

function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}

async function main() {
  console.log(`\nTarget: ${BASE}\n`);

  const health = await (await fetch(`${BASE}/api/health`)).json();
  check('health endpoint responds', health.ok === true);
  console.log(`       asr=${health.asr} llm=${health.llm} (demo mode when both false)\n`);

  const created = await fetch(`${BASE}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: CODE, name: 'E2E Runner', studentNo: 'E2E-001' })
  });
  const session = await created.json();
  check('session created', created.status === 201, JSON.stringify(session).slice(0, 160));
  if (!session.sessionId) process.exit(1);

  const { sessionId } = session;
  check('questions returned', Array.isArray(session.questions) && session.questions.length > 0);

  // NUS2027 is a locked script: the same four questions in the same order, 100s each.
  if (CODE === 'NUS2027') {
    const qs = session.questions;
    check('fixed script serves exactly 4 questions', qs.length === 4, `got ${qs.length}`);
    check('fixed script answer limit is 100s', session.template && session.template.answerSeconds === 100, JSON.stringify(session.template));
    check('fixed script opens on the resume question', /Walk me through one specific internship/i.test(qs[0].text));
    check('fixed script closes on the AI-in-HR question', /ChatGPT/i.test(qs[3].text));
  }

  for (let i = 0; i < session.questions.length; i++) {
    const payload = Buffer.alloc(48 * 1024, 7); // fake media bytes
    const res = await fetch(`${BASE}/api/sessions/${sessionId}/answers/${i}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'video/webm',
        'X-Duration': '87.5',
        'X-Interrupted': '0'
      },
      body: payload
    });
    check(`answer ${i} uploaded`, res.status === 201, `status ${res.status}`);
  }

  const dupe = await fetch(`${BASE}/api/sessions/${sessionId}/answers/0`, {
    method: 'POST',
    headers: { 'Content-Type': 'video/webm', 'X-Duration': '10' },
    body: Buffer.from('x')
  });
  check('duplicate answer rejected', dupe.status === 409, `status ${dupe.status}`);

  const fin = await fetch(`${BASE}/api/sessions/${sessionId}/finish`, { method: 'POST' });
  check('finish accepted', fin.status === 202, `status ${fin.status}`);

  let report = null;
  for (let i = 0; i < 40; i++) {
    const res = await (await fetch(`${BASE}/api/sessions/${sessionId}/report`)).json();
    if (res.ready) {
      report = res.report;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  check('report became ready', Boolean(report));
  if (!report) process.exit(1);

  check('four dimensions scored', report.rubric.length === 4, `got ${report.rubric.length}`);
  check('AI total present', typeof report.totals.aiPercent === 'number', String(report.totals.aiPercent));
  check('every answer has scores', report.answers.every((a) => a.scores.length === 4));
  check('every answer has a skeleton', report.answers.every((a) => a.summary && a.summary.skeleton.length > 0));
  check('answer ids exposed', report.answers.every((a) => typeof a.answerId === 'string'));

  const mediaUrl = report.answers[0].videoUrl;
  const media = await fetch(`${BASE}${mediaUrl}`, { headers: { Range: 'bytes=0-99' } });
  check('media streams with 206', media.status === 206, `status ${media.status}`);

  const login = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASSWORD })
  });
  check('admin login', login.status === 200, `status ${login.status}`);
  const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');

  const badLogin = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'nope' })
  });
  check('wrong password rejected', badLogin.status === 401);

  const unauth = await fetch(`${BASE}/api/admin/sessions`);
  check('admin api rejects anonymous', unauth.status === 401, `status ${unauth.status}`);

  const list = await (await fetch(`${BASE}/api/admin/sessions`, { headers: { Cookie: cookie } })).json();
  check('session appears in admin list', list.sessions.some((s) => s.id === sessionId));

  const target = report.answers[0];
  const dim = report.rubric[0].name;
  const scored = await fetch(`${BASE}/api/admin/scores`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      answerId: target.answerId,
      dimension: dim,
      humanScore: 4,
      humanComment: 'e2e note'
    })
  });
  check('human score saved', scored.status === 200, `status ${scored.status}`);

  const detail = await (await fetch(`${BASE}/api/admin/sessions/${sessionId}`, { headers: { Cookie: cookie } })).json();
  const persisted = detail.answers[0].scores.find((s) => s.dimension === dim);
  check('human score persisted', persisted && persisted.humanScore === 4, JSON.stringify(persisted));
  check('human total computed', typeof detail.totals.humanPercent === 'number', String(detail.totals.humanPercent));

  const csv = await fetch(`${BASE}/api/admin/export.csv`, { headers: { Cookie: cookie } });
  const csvBytes = new Uint8Array(await csv.arrayBuffer());
  const csvText = new TextDecoder('utf-8').decode(csvBytes);
  check('csv exported', csv.status === 200 && csvText.includes('E2E-001'));
  check(
    'csv starts with UTF-8 BOM (Excel-safe)',
    csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf,
    `got ${csvBytes[0].toString(16)} ${csvBytes[1].toString(16)} ${csvBytes[2].toString(16)}`
  );

  const rubric = await (await fetch(`${BASE}/api/admin/rubric`, { headers: { Cookie: cookie } })).json();
  const badWeights = await fetch(`${BASE}/api/admin/rubric`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ rubric: rubric.rubric.map((r) => ({ ...r, weight: 0.5 })) })
  });
  check('rubric weight validation', badWeights.status === 400, `status ${badWeights.status}`);

  /* ------- second interview kind: job must score on its own rubric ------- */
  const jobCreated = await fetch(`${BASE}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: CODE_JOB, name: 'E2E Job', studentNo: 'E2E-002' })
  });
  const jobSession = await jobCreated.json();
  check(
    'job session created with kind=job',
    jobCreated.status === 201 && jobSession.template && jobSession.template.kind === 'job',
    JSON.stringify(jobSession).slice(0, 160)
  );

  let jobReport = null;
  if (jobSession.sessionId) {
    for (let i = 0; i < jobSession.questions.length; i++) {
      await fetch(`${BASE}/api/sessions/${jobSession.sessionId}/answers/${i}`, {
        method: 'POST',
        headers: { 'Content-Type': 'audio/webm', 'X-Duration': '71' },
        body: Buffer.alloc(24 * 1024, 3)
      });
    }
    await fetch(`${BASE}/api/sessions/${jobSession.sessionId}/finish`, { method: 'POST' });
    for (let i = 0; i < 40; i++) {
      const res = await (await fetch(`${BASE}/api/sessions/${jobSession.sessionId}/report`)).json();
      if (res.ready) {
        jobReport = res.report;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  check('job report became ready', Boolean(jobReport));
  if (jobReport) {
    const names = jobReport.rubric.map((r) => r.name);
    check('job report uses the job rubric', jobReport.rubric.length === 4 && names.includes('\u5c97\u4f4d\u5339\u914d'), names.join('/'));
    check(
      'job rubric weights sum to 1',
      Math.abs(jobReport.rubric.reduce((a, r) => a + r.weight, 0) - 1) < 0.001,
      jobReport.rubric.map((r) => r.weight).join('+')
    );
    check('job report carries kind=job', jobReport.session.kind === 'job', String(jobReport.session.kind));
    check('job answers scored on 4 dims', jobReport.answers.every((a) => a.scores.length === 4));
  }

  /* ------- a missing invite code must not block anyone ------- */
  const noCode = await fetch(`${BASE}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: '', name: 'E2E NoCode', studentNo: 'E2E-003' })
  });
  const noCodeBody = await noCode.json();
  check('blank invite code falls back to default room', noCode.status === 201 && Boolean(noCodeBody.sessionId), JSON.stringify(noCodeBody).slice(0, 160));

  /* ------- the door is a picker now, not a magic code ------- */
  const catalog = await (await fetch(`${BASE}/api/catalog`)).json();
  check('catalogue exposes schools and industries', Array.isArray(catalog.schools) && Array.isArray(catalog.industries), JSON.stringify(catalog).slice(0, 160));

  const programme = (catalog.schools[0]?.degrees[0]?.programmes || [])[0];
  check('first programme is catalogued (NUS HCMA)', Boolean(programme && programme.name.includes('Human Capital')), JSON.stringify(programme));

  if (programme) {
    const pick = await fetch(`${BASE}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track: 'school', programmeId: programme.id, name: 'E2E Picker', studentNo: 'E2E-004' })
    });
    const pickBody = await pick.json();
    check('picking a programme serves its script', pick.status === 201 && pickBody.questions.length === 4 && pickBody.template.answerSeconds === 100, JSON.stringify(pickBody.template));
    check('session records what was applied for', String(pickBody.target || '').includes('Human Capital'), String(pickBody.target));
  }

  const generalSchool = await (await fetch(`${BASE}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track: 'school', name: 'E2E General', studentNo: 'E2E-005' })
  })).json();
  const generalJob = await (await fetch(`${BASE}/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track: 'job', name: 'E2E General', studentNo: 'E2E-006' })
  })).json();
  check('general school room samples the plain bank', generalSchool.questions.length === 3 && generalSchool.template.answerSeconds === 90, JSON.stringify(generalSchool.template));
  check('general job room stays on the job bank', generalJob.template.kind === 'job' && generalJob.questions.length === 3, JSON.stringify(generalJob.template));
  check('a programme question never leaks into a general room', !generalSchool.questions.some((q) => /ChatGPT/.test(q.text)), JSON.stringify(generalSchool.questions.map((q) => q.text)));

  console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failure(s)\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\nTest crashed:', err);
  process.exit(1);
});
