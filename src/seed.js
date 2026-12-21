'use strict';

const { uid, now, all, get, run } = require('./db');

/* ---------------------------------------------------------------------------
 * Two interview kinds share one engine but not one yardstick:
 *   school = graduate-admissions interview (English, programme fit + potential)
 *   job    = hiring interview (Chinese, job fit + proven outcomes)
 * Weights below encode the difference in emphasis.
 * ------------------------------------------------------------------------- */

const SCHOOL_RUBRIC = [
  {
    name: 'Relevance',
    weight: 0.25,
    anchor1: 'Does not answer the question; drifts to a prepared topic.',
    anchor3: 'Answers eventually, but the opening 10 seconds are unfocused.',
    anchor5: 'States the direct answer within the first 10 seconds and stays on the question throughout.'
  },
  {
    name: 'Structure',
    weight: 0.25,
    anchor1: 'No recognisable order; thoughts arrive at random.',
    anchor3: 'Some sequence exists but transitions are abrupt or repeated.',
    anchor5: 'A clear framework is audible (STAR or four-part), with obvious signposting.'
  },
  {
    name: 'Specificity',
    weight: 0.25,
    anchor1: 'Only adjectives and generalities, no situation at all.',
    anchor3: 'Mentions an example but stays vague on own actions and results.',
    anchor5: 'Concrete situation, named personal actions, and a measurable outcome.'
  },
  {
    name: 'Delivery',
    weight: 0.25,
    anchor1: 'Sounds read aloud; eyes leave the lens; badly over or under time.',
    anchor3: 'Understandable but fast, with several filler words.',
    anchor5: 'Steady pace, looks at the lens, lands between 80 and 90 seconds.'
  }
];

const JOB_RUBRIC = [
  {
    name: '\u5c97\u4f4d\u5339\u914d',
    weight: 0.3,
    anchor1: '\u8bb2\u7684\u5168\u662f\u901a\u7528\u4f18\u70b9\uff0c\u770b\u4e0d\u51fa\u4e3a\u4ec0\u4e48\u662f\u8fd9\u4e2a\u5c97\u4f4d\u3001\u8fd9\u5bb6\u516c\u53f8\u3002',
    anchor3: '\u6709\u76f8\u5173\u6027\uff0c\u4f46\u52a8\u673a\u505c\u5728\u201c\u884c\u4e1a\u524d\u666f\u597d\u201d\u8fd9\u79cd\u4eba\u4eba\u53ef\u8bf4\u7684\u5c42\u9762\u3002',
    anchor5: '\u8bf4\u6e05\u5c97\u4f4d\u8981\u6c42\u7684\u5177\u4f53\u80fd\u529b\u3001\u81ea\u5df1\u5df2\u6709\u7684\u8bc1\u636e\u3001\u4ee5\u53ca\u4e3a\u4ec0\u4e48\u662f\u8fd9\u5bb6\u516c\u53f8\u8fd9\u4e2a\u9636\u6bb5\u3002'
  },
  {
    name: '\u6210\u679c\u4e0e\u8bc1\u636e',
    weight: 0.3,
    anchor1: '\u53ea\u6709\u201c\u8d1f\u8d23\u8fc7\u201d\u201c\u53c2\u4e0e\u8fc7\u201d\uff0c\u6ca1\u6709\u4efb\u4f55\u7ed3\u679c\u3002',
    anchor3: '\u6709\u7ed3\u679c\u4f46\u8bf4\u4e0d\u6e05\u81ea\u5df1\u7684\u8d21\u732e\uff0c\u6216\u7f3a\u5c11\u6570\u5b57\u3002',
    anchor5: '\u60c5\u5883\u3001\u4efb\u52a1\u3001\u672c\u4eba\u52a8\u4f5c\u3001\u53ef\u91cf\u5316\u7ed3\u679c\u5b8c\u6574\uff0c\u6570\u5b57\u6709\u53e3\u5f84\uff08\u57fa\u671f\u3001\u8303\u56f4\uff09\u3002'
  },
  {
    name: '\u601d\u8fa8\u4e0e\u89e3\u9898',
    weight: 0.2,
    anchor1: '\u7ed3\u8bba\u5148\u884c\u5374\u6ca1\u4f9d\u636e\uff0c\u6216\u7b54\u975e\u6240\u95ee\u3002',
    anchor3: '\u6709\u4f9d\u636e\u4f46\u505c\u5728\u5e38\u8bc6\u5c42\u9762\uff0c\u6ca1\u6709\u771f\u6b63\u7684\u53d6\u820d\u3002',
    anchor5: '\u5224\u65ad + \u4f9d\u636e + \u8fb9\u754c\u6761\u4ef6\uff0c\u80fd\u8bf4\u6e05\u4ec0\u4e48\u60c5\u51b5\u4e0b\u4f1a\u6539\u53d8\u7ed3\u8bba\u3002'
  },
  {
    name: '\u8868\u8fbe\u4e0e\u6c9f\u901a',
    weight: 0.2,
    anchor1: '\u5ff5\u7a3f\u611f\u660e\u663e\u3001\u773c\u795e\u6f02\u79bb\uff0c\u4e25\u91cd\u8d85\u65f6\u6216\u4e25\u91cd\u4e0d\u8db3\u3002',
    anchor3: '\u80fd\u542c\u61c2\uff0c\u4f46\u8bed\u901f\u504f\u5feb\u3001\u53e3\u5934\u8bed\u591a\u3002',
    anchor5: '\u8bed\u901f\u7a33\u5b9a\u3001\u770b\u955c\u5934\u3001\u91cd\u70b9\u6709\u505c\u987f\uff0c80\u201390 \u79d2\u5185\u6536\u4f4f\u3002'
  }
];

const SCHOOL_QUESTIONS = [
  ['motivation', 'Why do you want to pursue this master\u2019s programme at NUS, and why now?', 'Programme fit', 'Names one specific course or module; links it to a concrete gap in current skills; states the timing reason (career inflection, not \u201cbecause it is the season\u201d).'],
  ['motivation', 'Which part of our curriculum excites you most, and what would you do with it?', 'Programme fit', 'Cites a real module, lab, or capstone; explains what output it enables; avoids generic praise of ranking.'],
  ['motivation', 'How does this programme connect to your career goal five years from now?', 'Career clarity', 'Short-term role after graduation; the capability the programme supplies; a plausible long-term direction.'],
  ['motivation', 'Why study in Singapore rather than your home country?', 'Programme fit', 'Names an industry link, hiring market, or regional access; not only \u201cculture\u201d or \u201csafe city\u201d.'],
  ['behavioral', 'Tell us about a time you faced a significant setback. How did you respond?', 'Resilience', 'A real setback with stakes; what the candidate personally did; a measurable recovery; what changed afterwards.'],
  ['behavioral', 'Describe a situation where you had to resolve a disagreement within a team.', 'Teamwork', 'Opposing positions stated fairly; the specific intervention; the outcome; no blaming of teammates.'],
  ['behavioral', 'Give an example of a time you had to learn something difficult under time pressure.', 'Learning agility', 'What the skill was; how the learning was sequenced; evidence of the deadline; the result.'],
  ['behavioral', 'Tell us about a project where you led without formal authority.', 'Leadership', 'The influence tactic used; who had to be convinced; the concrete outcome.'],
  ['behavioral', 'Tell us about a time you received critical feedback. What did you do with it?', 'Self-awareness', 'The actual feedback quoted; the initial reaction; the behaviour change; later evidence.'],
  ['critical', 'How do you think AI will change your intended industry over the next five years?', 'Critical thinking', 'A specific mechanism, not \u201cit will be big\u201d; one clear beneficiary and one clear loser; a view the candidate commits to.'],
  ['critical', 'What is one assumption in your field that you think is wrong, and why?', 'Critical thinking', 'Names the assumption precisely; gives one counter-example; concedes what would change their mind.'],
  ['critical', 'Should a young company prioritise growth or profitability? Defend your view.', 'Critical thinking', 'Takes a position; states the condition under which it flips; uses one concrete case.'],
  ['reflective', 'What is your biggest weakness, and what are you actively doing about it?', 'Self-awareness', 'A real, non-fatal weakness; visible corrective system; evidence of partial progress.'],
  ['reflective', 'If you are not admitted this cycle, what will you do?', 'Resilience', 'A concrete plan B with dates; what would be improved before reapplying; no despair and no indifference.'],
  ['reflective', 'What would your teammates say is the most difficult thing about working with you?', 'Self-awareness', 'A candid answer owned by the candidate; the context where it shows; how they compensate.']
];

const JOB_QUESTIONS = [
  ['motivation', '\u4e3a\u4ec0\u4e48\u79bb\u5f00\u4e0a\u4e00\u4efd\u5de5\u4f5c\uff1f\u4e3a\u4ec0\u4e48\u9009\u8fd9\u4e2a\u5c97\u4f4d\u800c\u4e0d\u662f\u540c\u884c\u5176\u4ed6\u673a\u4f1a\uff1f', '\u5c97\u4f4d\u5339\u914d', '\u79bb\u804c\u539f\u56e0\u4e0d\u62a5\u6028\u524d\u4e1c\u5bb6\uff1b\u8bf4\u51fa\u76ee\u6807\u5c97\u4f4d\u7684\u5177\u4f53\u8981\u6c42\uff1b\u7ed9\u51fa\u81ea\u5df1\u5df2\u6709\u7684\u5bf9\u5e94\u8bc1\u636e\uff1b\u80fd\u8bf4\u6e05\u4e3a\u4f55\u662f\u8fd9\u5bb6\u516c\u53f8\u3002'],
  ['motivation', '\u4f60\u5e0c\u671b\u4e09\u5e74\u540e\u5728\u8fd9\u4e2a\u5c97\u4f4d\u4e0a\u505a\u5230\u4ec0\u4e48\u7a0b\u5ea6\uff1f\u4e3a\u4ec0\u4e48\uff1f', '\u804c\u4e1a\u89c4\u5212', '\u6709\u9636\u6bb5\u6027\u76ee\u6807\uff08\u80fd\u5e26\u591a\u5927\u56e2\u961f/\u505a\u5230\u4ec0\u4e48\u4e1a\u52a1\uff09\uff1b\u8bf4\u660e\u4e3a\u4f55\u8fd9\u4e2a\u5e73\u53f0\u80fd\u652f\u6491\uff1b\u4e0d\u6cdb\u6cdb\u8c08\u201c\u6210\u957f\u201d\u3002'],
  ['behavioral', '\u8bb2\u4e00\u6b21\u4f60\u548c\u540c\u4e8b\u6216\u8de8\u90e8\u95e8\u53d1\u751f\u5206\u6b67\uff0c\u4f60\u662f\u600e\u4e48\u5904\u7406\u7684\uff1f', '\u56e2\u961f\u534f\u4f5c', '\u51b2\u7a81\u53cc\u65b9\u8bc9\u6c42\u8bf4\u6e05\uff1b\u4f60\u5177\u4f53\u505a\u4e86\u4ec0\u4e48\uff08\u4e0d\u662f\u201c\u6c9f\u901a\u4e86\u4e00\u4e0b\u201d\uff09\uff1b\u7ed3\u679c\u4ee5\u53ca\u4e8b\u540e\u5efa\u7acb\u7684\u673a\u5236\u3002'],
  ['behavioral', '\u8bb2\u4e00\u6b21\u9879\u76ee\u5931\u8d25\u6216\u4e25\u91cd\u5ef6\u671f\uff0c\u4f60\u505a\u4e86\u4ec0\u4e48\uff1f', '\u6297\u538b\u4e0e\u590d\u76d8', '\u8bf4\u6e05\u8d23\u4efb\u8fb9\u754c\uff0c\u4e0d\u63a8\u8bff\uff1b\u5f53\u65f6\u7684\u5177\u4f53\u52a8\u4f5c\uff1b\u635f\u5931\u6709\u591a\u5927\uff1b\u590d\u76d8\u540e\u6539\u4e86\u4ec0\u4e48\u3002'],
  ['behavioral', '\u8bb2\u4e00\u6b21\u4f60\u6ca1\u6709\u6c47\u62a5\u5173\u7cfb\uff0c\u5374\u63a8\u52a8\u522b\u4eba\u914d\u5408\u4f60\u5b8c\u6210\u4e8b\u60c5\u3002', '\u5f71\u54cd\u529b', '\u5bf9\u65b9\u4e3a\u4f55\u613f\u610f\u914d\u5408\uff1b\u4f60\u7528\u4e86\u4ec0\u4e48\u624b\u6bb5\uff08\u6570\u636e\u3001\u5229\u76ca\u3001\u4e0a\u7ea7\u652f\u6301\uff09\uff1b\u7ed3\u679c\u3002'],
  ['critical', '\u4f60\u600e\u4e48\u770b\u8fd9\u4e2a\u884c\u4e1a\u672a\u6765\u4e09\u5e74\u7684\u53d8\u5316\uff1f\u5bf9\u4f60\u7684\u5c97\u4f4d\u610f\u5473\u7740\u4ec0\u4e48\uff1f', '\u884c\u4e1a\u7406\u89e3', '\u4e00\u4e2a\u5177\u4f53\u53d8\u91cf\uff08\u653f\u7b56/\u6280\u672f/\u4f9b\u9700\uff09\uff1b\u5bf9\u5c97\u4f4d\u7684\u5177\u4f53\u5f71\u54cd\uff1b\u4f60\u6253\u7b97\u600e\u4e48\u5e94\u5bf9\u3002'],
  ['critical', '\u5982\u679c\u4e0a\u7ea7\u8981\u4f60\u7528\u4e0d\u5408\u89c4\u7684\u65b9\u5f0f\u51b2\u4e1a\u7ee9\uff0c\u4f60\u600e\u4e48\u529e\uff1f', '\u98ce\u9669\u4e0e\u539f\u5219', '\u5148\u8bf4\u6e05\u5e95\u7ebf\uff1b\u518d\u7ed9\u66ff\u4ee3\u65b9\u6848\uff08\u5408\u89c4\u8fbe\u6210\u76ee\u6807\uff09\uff1b\u8bf4\u6e05\u4ec0\u4e48\u60c5\u51b5\u4e0b\u4f1a\u5347\u7ea7\u4e0a\u62a5\u3002'],
  ['reflective', '\u4f60\u6700\u5927\u7684\u77ed\u677f\u662f\u4ec0\u4e48\uff1f\u4f60\u6b63\u5728\u600e\u4e48\u8865\uff1f', '\u81ea\u6211\u8ba4\u77e5', '\u77ed\u677f\u771f\u5b9e\u4e14\u4e0d\u662f\u81f4\u547d\u4f24\uff1b\u6709\u53ef\u89c1\u7684\u7ea0\u6b63\u52a8\u4f5c\uff1b\u6709\u9636\u6bb5\u6027\u8fdb\u5c55\u8bc1\u636e\u3002'],
  ['reflective', '\u4f60\u4e0a\u4e00\u4efd\u5de5\u4f5c\u91cc\uff0c\u6700\u4e0d\u6ee1\u610f\u81ea\u5df1\u7684\u4e00\u70b9\u662f\u4ec0\u4e48\uff1f', '\u81ea\u6211\u8ba4\u77e5', '\u5177\u4f53\u5230\u4e00\u4ef6\u4e8b\uff1b\u5f52\u56e0\u5728\u81ea\u5df1\u800c\u975e\u73af\u5883\uff1b\u73b0\u5728\u5982\u4f55\u907f\u514d\u91cd\u8ba1\u3002'],
  ['reflective', '\u5982\u679c\u8fd9\u6b21\u9762\u8bd5\u6ca1\u901a\u8fc7\uff0c\u4f60\u4f1a\u600e\u4e48\u63d0\u5347\uff1f', '\u6210\u957f\u6027', '\u6709\u5177\u4f53\u5b66\u4e60\u8def\u5f84\u4e0e\u65f6\u95f4\u8868\uff1b\u80fd\u8bf4\u51fa\u9762\u8bd5\u4e2d\u81ea\u5df1\u611f\u89c9\u7684\u4e0d\u8db3\uff1b\u65e2\u4e0d\u81ea\u66b4\u81ea\u5f03\u4e5f\u4e0d\u6ca1\u6240\u8c13\u3002'],
  ['behavioral', '\u8bb2\u4e00\u6b21\u8d44\u6e90\u4e0d\u591f\uff08\u4eba\u624b/\u9884\u7b97/\u65f6\u95f4\uff09\u4f60\u4ecd\u7136\u628a\u76ee\u6807\u5b8c\u6210\u7684\u7ecf\u5386\u3002', '\u6267\u884c\u529b', '\u8d44\u6e90\u7f3a\u53e3\u6709\u591a\u5927\uff1b\u4f60\u505a\u4e86\u54ea\u51e0\u4e2a\u53d6\u820d\uff1b\u6700\u7ec8\u6570\u636e\uff1b\u4ee3\u4ef7\u662f\u4ec0\u4e48\u3002']
];

/* ---------------------------------------------------------------------------
 * Fixed script for invite code NUS2027 (HCMA cohort): four set questions, in this
 * order, 100 seconds each. They live in the school bank so they stay editable and
 * scored like any other question, but only this template pulls them — and it pulls
 * all four in order, so every student in the cohort answers the same set.
 * ------------------------------------------------------------------------- */

const NUS_SCRIPT_QUESTIONS = [
  [
    'behavioral',
    'Walk me through one specific internship or project listed on your resume. What did you do, and what did you learn from it?',
    'Experience depth',
    'Names one concrete internship or project; states own role and actions rather than "we"; one specific difficulty faced; a transferable lesson this programme would build on.'
  ],
  [
    'motivation',
    'Why did you choose the NUS HCMA programme? Which courses or features of the programme interest you most?',
    'Programme fit',
    'Names real HCMA modules or features (people analytics, human capital, capstone); links them to a specific gap or goal; explains NUS against an alternative.'
  ],
  [
    'motivation',
    'What is your intended career path?',
    'Career clarity',
    'A concrete first role after graduation; the capability it requires; a direction three to five years out; consistent with what HCMA actually teaches.'
  ],
  [
    'critical',
    'How do you think AI technologies such as ChatGPT will affect the HR field? Which functions do you think it may replace?',
    'Critical thinking',
    'Names specific HR functions at risk (screening, scheduling, drafting, reporting); says what stays human and why; gives a mechanism, not "AI changes everything".'
  ]
];

function seedRubric(kind, list) {
  if (get('SELECT COUNT(*) AS c FROM rubric WHERE kind = ?', kind).c) return;
  list.forEach((r, i) => {
    run(
      'INSERT INTO rubric (id, name, weight, anchor1, anchor3, anchor5, position, kind) VALUES (?,?,?,?,?,?,?,?)',
      uid(8), r.name, r.weight, r.anchor1, r.anchor3, r.anchor5, i, kind
    );
  });
}

function seedQuestions(kind, list, pin = {}) {
  // Idempotent per question text, not per bank: a cohort script added after the first
  // boot still lands without wiping the questions a teacher has since edited.
  for (const [type, text, dimension, points] of list) {
    if (get('SELECT id FROM questions WHERE text = ?', text)) continue;
    run(
      'INSERT INTO questions (id, type, text, dimension, good_points, suggest_seconds, active, created_at, kind, programme_id, company_id) VALUES (?,?,?,?,?,?,1,?,?,?,?)',
      uid(8), type, text, dimension, points, 90, now(), kind,
      pin.programmeId || null, pin.companyId || null
    );
  }
}

/* A programme is what a candidate applies to: school + degree + name. It may own the
   template that serves it; without one the general room of that kind is used. */
function seedProgramme({ school, degree, name }) {
  let row = get('SELECT * FROM programmes WHERE school = ? AND degree = ? AND name = ?', school, degree, name);
  if (!row) {
    const id = uid(8);
    run(
      'INSERT INTO programmes (id, school, degree, name, template_id, active, created_at) VALUES (?,?,?,?,?,1,?)',
      id, school, degree, name, null, now()
    );
    row = get('SELECT * FROM programmes WHERE id = ?', id);
  }
  return row;
}

function seedTemplate({ code, name, kind, questionCount = 3, prepSeconds = 30, answerSeconds = 90, script = null }) {
  let tpl = get('SELECT * FROM templates WHERE UPPER(code) = ?', code);
  if (!tpl) {
    const tplId = uid(8);
    run(
      'INSERT INTO templates (id, name, prep_seconds, answer_seconds, question_count, allow_retry, strict_mode, code, created_at, kind) VALUES (?,?,?,?,?,?,?,?,?,?)',
      tplId, name, prepSeconds, answerSeconds, questionCount, 0, 1, code, now(), kind
    );
    tpl = get('SELECT * FROM templates WHERE id = ?', tplId);
  }

  // A script template is a fixed set in a fixed order: no sampling, no repair.
  if (script) {
    const ids = script
      .map((text) => get('SELECT id FROM questions WHERE text = ? AND active = 1', text))
      .filter(Boolean)
      .map((r) => r.id);
    if (ids.length !== script.length) return tpl.id; // a question went missing — leave the template alone
    run(
      `UPDATE templates
         SET lock_pool = 1, answer_seconds = ?, question_count = ?,
             name = CASE WHEN name IN (?, ?) THEN ? ELSE name END
       WHERE id = ?`,
      answerSeconds, ids.length, 'NUS Master \u00b7 Standard mock', 'NUS HCMA \u00b7 Fixed 4-question mock', name, tpl.id
    );
    run('DELETE FROM template_questions WHERE template_id = ?', tpl.id);
    ids.forEach((qid, i) => {
      run('INSERT INTO template_questions (template_id, question_id, position) VALUES (?,?,?)', tpl.id, qid, i);
    });
    return tpl.id;
  }

  if (tpl.lock_pool) return tpl.id;

  // Otherwise the template pool should hold every general question of its kind;
  // question_count only decides how many get sampled per session. Questions pinned to a
  // specific programme/company stay out, so a general room never serves a targeted prompt.
  const have = new Set(
    all('SELECT question_id FROM template_questions WHERE template_id = ?', tpl.id).map((r) => r.question_id)
  );
  let pos = have.size;
  for (const q of all(
    `SELECT id FROM questions
      WHERE kind = ? AND active = 1 AND programme_id IS NULL AND company_id IS NULL
      ORDER BY created_at`,
    kind
  )) {
    if (have.has(q.id)) continue;
    run('INSERT INTO template_questions (template_id, question_id, position) VALUES (?,?,?)', tpl.id, q.id, pos++);
    have.add(q.id);
  }
  return tpl.id;
}

function seed() {
  seedRubric('school', SCHOOL_RUBRIC);
  seedRubric('job', JOB_RUBRIC);

  seedQuestions('school', SCHOOL_QUESTIONS);
  seedQuestions('job', JOB_QUESTIONS);

  // The first catalogued programme: NUS HCMA. Its four questions are pinned to it.
  const hcma = seedProgramme({
    school: '\u65b0\u52a0\u5761\u56fd\u7acb\u5927\u5b66',
    degree: '\u7855\u58eb\u7814\u7a76\u751f',
    name: '\u4eba\u529b\u8d44\u672c\u7ba1\u7406\u4e0e\u5206\u6790\u7406\u5b66\uff08Master of Science in Human Capital Management and Analytics\uff09'
  });
  seedQuestions('school', NUS_SCRIPT_QUESTIONS, { programmeId: hcma.id });
  for (const [, text] of NUS_SCRIPT_QUESTIONS) {
    run('UPDATE questions SET programme_id = ? WHERE text = ?', hcma.id, text);
  }

  const hcmaTpl = seedTemplate({
    code: 'NUS2027',
    name: 'NUS HCMA \u00b7 Fixed 4-question mock',
    kind: 'school',
    questionCount: NUS_SCRIPT_QUESTIONS.length,
    answerSeconds: 100,
    script: NUS_SCRIPT_QUESTIONS.map((q) => q[1])
  });
  if (hcmaTpl && !hcma.template_id) run('UPDATE programmes SET template_id = ? WHERE id = ?', hcmaTpl, hcma.id);

  // General rooms: reached by picking 通用 at the door, or by leaving everything blank.
  seedTemplate({ code: 'SCHOOL', name: '\u901a\u7528 \u00b7 \u5347\u5b66\u9762\u8bd5 / General school', kind: 'school' });
  seedTemplate({ code: 'CAREER2026', name: '\u901a\u7528 \u00b7 \u6c42\u804c\u9762\u8bd5 / General job', kind: 'job' });
  run(
    "UPDATE templates SET name = ? WHERE UPPER(code) = 'CAREER2026' AND name = ?",
    '\u901a\u7528 \u00b7 \u6c42\u804c\u9762\u8bd5 / General job',
    '\u804c\u573a\u9762\u8bd5 \u00b7 \u6807\u51c6\u6a21\u62df'
  );
}

module.exports = { seed, SCHOOL_RUBRIC, JOB_RUBRIC };
