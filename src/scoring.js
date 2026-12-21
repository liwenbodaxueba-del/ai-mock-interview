'use strict';

const FILLERS = ['um', 'uh', 'erm', 'like', 'you know', 'actually', 'basically', 'sort of', 'kind of', 'i mean'];

const ASR_BASE = (process.env.ASR_BASE_URL || '').replace(/\/+$/, '');
const ASR_KEY = process.env.ASR_API_KEY || '';
const ASR_MODEL = process.env.ASR_MODEL || 'whisper-1';

const LLM_BASE = (process.env.LLM_BASE_URL || '').replace(/\/+$/, '');
const LLM_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'gpt-4o-mini';
const LLM_TEMP = Number(process.env.LLM_TEMPERATURE || 0.2);

const asrEnabled = Boolean(ASR_BASE);
const llmEnabled = Boolean(LLM_BASE);

function countWords(text) {
  return (text || '').trim().split(/\s+/).filter(Boolean).length;
}

function countFillers(text) {
  const t = ' ' + (text || '').toLowerCase().replace(/[^a-z' ]/g, ' ') + ' ';
  let total = 0;
  const hits = {};
  for (const f of FILLERS) {
    const re = new RegExp('\\b' + f.replace(/ /g, '\\s+') + '\\b', 'g');
    const m = t.match(re);
    if (m) {
      hits[f] = m.length;
      total += m.length;
    }
  }
  return { total, hits };
}

function buildMetrics(transcript, duration) {
  const words = countWords(transcript);
  const minutes = Math.max(duration || 0, 1) / 60;
  const fillers = countFillers(transcript);
  return {
    words,
    wpm: Math.round(words / minutes),
    fillers: fillers.total,
    fillerHits: fillers.hits,
    fillerPer100: words ? Math.round((fillers.total / words) * 1000) / 10 : 0
  };
}

async function transcribe(buffer, mime, filename) {
  if (!asrEnabled) return { ok: false, transcript: '', error: 'ASR not configured' };
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime || 'video/webm' }), filename || 'answer.webm');
  form.append('model', ASR_MODEL);
  form.append('response_format', 'json');
  try {
    const res = await fetch(ASR_BASE + '/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + ASR_KEY },
      body: form
    });
    if (!res.ok) {
      const body = await res.text();
      return { ok: false, transcript: '', error: `ASR ${res.status}: ${body.slice(0, 300)}` };
    }
    const json = await res.json();
    return { ok: true, transcript: (json.text || '').trim(), error: null };
  } catch (err) {
    return { ok: false, transcript: '', error: 'ASR request failed: ' + err.message };
  }
}

function rubricBlock(rubric) {
  return rubric
    .map(
      (r) =>
        `- ${r.name} (weight ${Math.round(r.weight * 100)}%)\n  1 = ${r.anchor1}\n  3 = ${r.anchor3}\n  5 = ${r.anchor5}`
    )
    .join('\n');
}

function systemPrompt(rubric, kind) {
  const job = kind === 'job';
  const persona = job
    ? 'You are a hiring manager scoring one spoken interview answer from a job candidate.'
    : 'You are a strict but fair admissions interview assessor for a Master\u2019s programme.';
  const extra = job
    ? [
        '7. Credit quantified outcomes only when the candidate states a baseline, a scope, and their own contribution. Team results the candidate cannot attribute score no higher than 3.',
        '8. Judge fit against the stated role requirements, not against prestige of past employers.',
        '9. Write every reason and the skeleton in the language of the transcript (Chinese transcript \u2192 Chinese output).',
        '10. Never ask the candidate to reveal age, gender, marital status, ethnicity, or other protected personal information; if the transcript volunteers it, ignore it entirely.'
      ]
    : [
        '7. Judge potential for the programme, not the prestige of the candidate\u2019s current school.'
      ];
  return [
    persona,
    'You score a single spoken answer against a fixed rubric.',
    '',
    'Rubric:',
    rubricBlock(rubric),
    '',
    'Hard rules:',
    '1. Output JSON only. No prose outside the JSON object.',
    '2. Every dimension score is an integer from 1 to 5.',
    '3. Every deduction must quote a short verbatim fragment from the transcript as evidence. Never invent content the candidate did not say.',
    '4. If evidence for a dimension is absent, give 1 and set the reason to "Not addressed".',
    '5. "skeleton" is a three-sentence outline of a stronger answer, not a script. Never write a full script.',
    '6. Judge what was said, not what you guess they meant. Do not reward accent, gender, or name.',
    ...extra,
    '',
    'Return this exact shape:',
    '{"dimension_scores":{"<name>":0},"deductions":[{"dimension":"","evidence":"","reason":""}],"skeleton":"","flags":{"overtime":false,"too_short":false,"off_topic":false}}'
  ].join('\n');
}

function userPrompt({ question, transcript, metrics, duration, answerSeconds }) {
  return [
    `Question: ${question.text}`,
    question.dimension ? `Assesses: ${question.dimension}` : '',
    question.good_points ? `What a strong answer usually contains: ${question.good_points}` : '',
    '',
    `Answer duration: ${duration.toFixed(1)}s (target ${answerSeconds}s).`,
    `Word count: ${metrics.words}. Speaking rate: ${metrics.wpm} wpm. Filler words: ${metrics.fillers} (${metrics.fillerPer100} per 100 words).`,
    metrics.fillerHits && Object.keys(metrics.fillerHits).length
      ? `Filler breakdown: ${Object.entries(metrics.fillerHits).map(([k, v]) => `${k}\u00d7${v}`).join(', ')}`
      : '',
    '',
    'Transcript:',
    transcript ? transcript : '(no transcript available)'
  ]
    .filter(Boolean)
    .join('\n');
}

function extractJson(text) {
  if (!text) return null;
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

function demoGrade({ question, rubric, metrics, duration, answerSeconds, kind }) {
  // Deterministic pseudo-scores so the demo flow is stable across reruns.
  let h = 0;
  const key = question.id + '|' + metrics.words + '|' + Math.round(duration);
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 100003;

  const base = 2 + (h % 3); // 2..4
  const deliveryName = rubric.find((r) => /Delivery|\u8868\u8fbe/.test(r.name))?.name;
  const dims = rubric.map((r, i) => {
    let score = 1 + (((h >> (i * 3)) % 5) + base - 2) % 5;
    score = Math.min(5, Math.max(1, score));
    const reason =
      r.name === deliveryName
        ? `Demo mode. Speaking rate ${metrics.wpm} wpm with ${metrics.fillers} filler words over ${duration.toFixed(0)}s.`
        : `Demo mode. Heuristic score from answer length (${metrics.words} words) and rubric position. Connect an LLM key for real assessment.`;
    return { name: r.name, score, reason };
  });

  return {
    dimension_scores: dims.reduce((acc, d) => ((acc[d.name] = d.score), acc), {}),
    deductions: dims
      .filter((d) => d.score <= 3)
      .map((d) => ({ dimension: d.name, evidence: '(demo)', reason: d.reason })),
    skeleton:
      kind === 'job'
        ? '\u5148\u7528\u4e00\u53e5\u8bdd\u7ed9\u51fa\u7ed3\u8bba\u6216\u5b9a\u4f4d\uff1b\u518d\u7528\u4e00\u4e2a\u5177\u4f53\u9879\u76ee\u8bf4\u6e05\u60c5\u5883\u3001\u4f60\u7684\u52a8\u4f5c\u4e0e\u53ef\u91cf\u5316\u7ed3\u679c\uff1b\u6700\u540e\u6536\u5728\u4e3a\u4ec0\u4e48\u662f\u8fd9\u4e2a\u5c97\u4f4d\u3001\u8fd9\u5bb6\u516c\u53f8\u3001\u8fd9\u4e2a\u9636\u6bb5\u3002'
        : 'Open with a one-line direct answer to the question. Give one concrete situation with your own action and a measurable result. Close by linking it to the programme and your next step.',
    flags: {
      overtime: duration > answerSeconds + 2,
      too_short: metrics.words < 40,
      off_topic: false
    },
    model: 'demo'
  };
}

async function gradeWithLLM({ question, rubric, transcript, metrics, duration, answerSeconds, kind }) {
  const body = {
    model: LLM_MODEL,
    temperature: LLM_TEMP,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt(rubric, kind) },
      { role: 'user', content: userPrompt({ question, transcript, metrics, duration, answerSeconds }) }
    ]
  };
  const res = await fetch(LLM_BASE + '/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + LLM_KEY
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`LLM ${res.status}: ${text.slice(0, 300)}`);
  }
  const json = await res.json();
  const raw = json.choices?.[0]?.message?.content || '';
  const parsed = extractJson(raw);
  if (!parsed) throw new Error('LLM returned non-JSON content');
  parsed.model = LLM_MODEL;
  return parsed;
}

function normalize(parsed, rubric, metrics, duration, answerSeconds) {
  const scores = parsed.dimension_scores || {};
  const deductions = Array.isArray(parsed.deductions) ? parsed.deductions : [];
  const out = rubric.map((r) => {
    let v = Number(scores[r.name]);
    if (!Number.isFinite(v)) v = 1;
    v = Math.min(5, Math.max(1, Math.round(v)));
    const d = deductions.find((x) => String(x.dimension || '').toLowerCase() === r.name.toLowerCase());
    return { name: r.name, score: v, reason: d ? `${d.evidence ? '\u201c' + d.evidence + '\u201d \u2014 ' : ''}${d.reason || ''}` : '' };
  });

  const flags = Object.assign(
    {
      overtime: duration > answerSeconds + 2,
      too_short: metrics.words < 40,
      off_topic: false
    },
    parsed.flags || {}
  );

  return {
    dimensions: out,
    skeleton: parsed.skeleton || '',
    flags,
    model: parsed.model || LLM_MODEL
  };
}

async function evaluate({ question, rubric, buffer, mime, filename, duration, answerSeconds, kind }) {
  let transcript = '';
  let asrStatus = 'skipped';
  let asrError = null;

  if (asrEnabled && buffer) {
    const r = await transcribe(buffer, mime, filename);
    if (r.ok) {
      transcript = r.transcript;
      asrStatus = transcript ? 'ok' : 'empty';
    } else {
      asrStatus = 'failed';
      asrError = r.error;
    }
  }

  const metrics = buildMetrics(transcript, duration);

  if (!llmEnabled) {
    const demo = demoGrade({ question, rubric, metrics, duration, answerSeconds, kind });
    const norm = normalize(demo, rubric, metrics, duration, answerSeconds);
    return { ...norm, transcript, asrStatus, asrError, metrics };
  }

  const raw = await gradeWithLLM({ question, rubric, transcript, metrics, duration, answerSeconds, kind });
  const norm = normalize(raw, rubric, metrics, duration, answerSeconds);
  return { ...norm, transcript, asrStatus, asrError, metrics };
}

module.exports = {
  evaluate,
  transcribe,
  buildMetrics,
  asrEnabled,
  llmEnabled
};
