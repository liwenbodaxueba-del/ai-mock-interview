'use strict';

const { uid, now, get, run } = require('./db');

const DEFAULT_RUBRIC = [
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

const DEFAULT_QUESTIONS = [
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

function seed() {
  const hasRubric = get('SELECT COUNT(*) AS c FROM rubric').c;
  if (!hasRubric) {
    DEFAULT_RUBRIC.forEach((r, i) => {
      run(
        'INSERT INTO rubric (id, name, weight, anchor1, anchor3, anchor5, position) VALUES (?,?,?,?,?,?,?)',
        uid(8), r.name, r.weight, r.anchor1, r.anchor3, r.anchor5, i
      );
    });
  }

  const hasQuestions = get('SELECT COUNT(*) AS c FROM questions').c;
  if (!hasQuestions) {
    DEFAULT_QUESTIONS.forEach(([type, text, dimension, points]) => {
      run(
        'INSERT INTO questions (id, type, text, dimension, good_points, suggest_seconds, active, created_at) VALUES (?,?,?,?,?,?,1,?)',
        uid(8), type, text, dimension, points, 90, now()
      );
    });
  }

  const hasTemplate = get('SELECT COUNT(*) AS c FROM templates').c;
  if (!hasTemplate) {
    const tplId = uid(8);
    run(
      'INSERT INTO templates (id, name, prep_seconds, answer_seconds, question_count, allow_retry, strict_mode, code, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      tplId, 'NUS Master \u00b7 Standard mock', 30, 90, 3, 0, 1, 'NUS2027', now()
    );
    const qs = require('./db').all('SELECT id FROM questions ORDER BY created_at LIMIT 15');
    qs.forEach((q, i) => {
      run('INSERT INTO template_questions (template_id, question_id, position) VALUES (?,?,?)', tplId, q.id, i);
    });
  }
}

module.exports = { seed, DEFAULT_RUBRIC };
