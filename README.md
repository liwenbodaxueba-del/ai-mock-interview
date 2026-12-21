# AI Mock Interview

A self-hosted, Kira-style asynchronous video interview trainer, built for teachers who run
mock interviews for students applying to graduate programmes.

It does four things and nothing else:

1. **Simulates the real rhythm** — random prompts, a hard preparation countdown, one take per
   question, no pause, no rewind, auto-stop at the limit.
2. **Stores the video** — one file per answer, written to disk, streamed back with HTTP range
   support so the player can seek.
3. **Scores on the spot** — speech-to-text, then an LLM applies *your* rubric and returns
   per-dimension scores with verbatim evidence plus a three-sentence skeleton.
4. **Lets a human override** — the teacher console shows AI and human scores side by side and
   exports both.

No build step. No npm dependencies. Node 22.5+ only.

Two interview kinds ship in the box, sharing one engine but **not** one yardstick:

| Kind | For | Question bank | Rubric emphasis |
|---|---|---|---|
| `school` | Graduate-admissions interviews | 15 English prompts | Relevance / Structure / Specificity / Delivery, 25% each |
| `job` | Hiring interviews | 11 Chinese prompts | 岗位匹配 30% / 成果与证据 30% / 思辨与解题 20% / 表达与沟通 20% |

Each kind keeps its own questions, rubric, weights and grading persona. A session is scored against
the rubric of the template it came from, so the two never bleed into each other.

---

## Quick start

```bash
git clone <this-repo>
cd ai-mock-interview
cp .env.example .env      # Windows: copy .env.example .env
# edit .env — at minimum set ADMIN_PASSWORD
npm start
```

Open:

| URL | What |
|---|---|
| http://localhost:3000 | Student entry |
| http://localhost:3000/admin | Teacher console (password from `.env`) |

First run creates `data/app.db`, seeds both rubrics, 30 questions across four types, and two
templates:

| Invite code | Kind | Questions | Answer limit |
|---|---|---|---|
| **`NUS2027`** | school | **all 4, fixed order** — HCMA cohort script | **100s** |
| **`CAREER2026`** | job | 3 sampled from 11 | 90s |

The invite code is **optional**. Left blank, the student drops into the default room (the oldest
template). A mistyped code returns a message telling them exactly that instead of a dead end —
nobody gets stuck at the door.

The device check is equally forgiving: the 10-second test take is optional, and if no camera is
available the interview still runs as a **voice-only** recording. Only a missing microphone plus
missing camera stops you, and that state offers a Retry button rather than a wall.

### Fixed scripts vs. sampled banks

A template works one of two ways, and the difference matters for grading fairness:

- **Sampled bank** (`CAREER2026`) — the template holds every active question of its kind and
  `question_count` decides how many are drawn at random for each student. Good for practice.
- **Fixed script** (`NUS2027`, `lock_pool = 1`) — the template holds exactly the questions in the
  script, in order, and serves all of them. Every student gets the identical set, which is the only
  way scores are comparable across a cohort.

The HCMA script is four questions at **100 seconds** each: a resume walk-through, why HCMA and
which courses, intended career path, then how AI such as ChatGPT changes HR and which functions it
may replace. The four live in the school bank, so they are editable in the console and scored like
any other question; the template itself is repaired from `src/seed.js` on boot, so a fresh clone
reproduces the same set. Editing the set means editing `NUS_SCRIPT_QUESTIONS` in `src/seed.js`.

Script templates are never sent through the bank repair, so the rest of the school bank cannot leak
into a fixed set.

Without ASR/LLM keys the app still runs end to end in **demo mode**: scores are heuristic and
labelled as such everywhere. That exists so you can rehearse the flow before wiring a provider.

---

## Configuration

All settings live in `.env`.

```ini
PORT=3000
ADMIN_PASSWORD=change-me-please

# Speech to text — any OpenAI-compatible /audio/transcriptions endpoint
ASR_BASE_URL=https://api.openai.com/v1
ASR_API_KEY=sk-...
ASR_MODEL=whisper-1

# Grading — any OpenAI-compatible /chat/completions endpoint
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=sk-...
LLM_MODEL=gpt-4o-mini
LLM_TEMPERATURE=0.2
```

Works with OpenAI, Azure OpenAI, DeepSeek, Moonshot, Qwen, and Doubao / Volcengine Ark, as long
as the endpoint speaks the OpenAI wire format. If your provider uses a different path, point
`*_BASE_URL` at the versioned root (`.../v1`) and keep the standard suffixes.

**Temperature must stay low.** At 0.2 the same recording scores within ±1 on every dimension.
Above 0.7 the numbers drift and the rubric stops being a teaching instrument.

---

## How the timing works

| Phase | Behaviour |
|---|---|
| Preparation | Counts down from `prep_seconds`. The student may start early. At zero, recording begins automatically. |
| Recording | Counts down from `answer_seconds`. At zero the recorder stops and uploads. A manual "finish" is allowed — that is not a retry. |
| Upload | Chunked stream to the server with progress. One automatic retry on failure. |
| Next | The next question starts immediately. No scores are shown until the whole set is done. |

Hard rules, enforced in `public/interview.js` and on the server:

- An answer row is immutable: the server rejects a second POST for the same position (`409`).
- Hiding the tab or switching apps during recording stops the take and marks it `interrupted`.
- Leaving the page triggers a native confirmation prompt.
- The session is closed after `/finish`; further uploads return `409`.

---

## Rubric design

The rubric is data, not code. Edit it in **Teacher console → Rubric**, and switch between the two
kinds with the tabs at the top — each kind stores its own dimensions and weights.

Each dimension has a weight and three anchors (score 1, 3, 5) written as *observable behaviour*.
Those anchors are injected verbatim into the grading prompt, so the quality of your anchors is
the quality of your scoring.

Defaults shipped for **school**:

| Dimension | Weight | Measures |
|---|---|---|
| Relevance | 25% | Answer in the first 10 seconds, stays on the question |
| Structure | 25% | An audible framework (STAR or four-part) |
| Specificity | 25% | Concrete situation, own actions, measurable result |
| Delivery | 25% | Pace, filler words, lands between 80–90s |

Defaults shipped for **job**:

| Dimension | Weight | Measures |
|---|---|---|
| 岗位匹配 | 30% | Role requirements, own evidence, why this company at this stage |
| 成果与证据 | 30% | Situation, own actions, quantified result with a stated baseline |
| 思辨与解题 | 20% | Judgement plus evidence plus the boundary where it flips |
| 表达与沟通 | 20% | Steady pace, looks at the lens, lands inside 80–90s |

The difference in weights is the point: admissions rewards potential and reasoning, hiring rewards
demonstrated outcomes and fit. Do not reuse one kind's anchors for the other — the wording drives
what the model actually listens for.

Score maths: each dimension is 1–5. `total = Σ(score × 5 × weight)` out of 20, reported as a
percentage. Human scores use the same scale and are stored alongside, never overwritten.

---

## What the model is told

The grading prompt (`src/scoring.js`) enforces:

- JSON only, dimension scores are integers 1–5.
- Every deduction must quote a verbatim fragment from the transcript — no invented content.
- A dimension with no evidence scores 1 with the reason `Not addressed`.
- `skeleton` is three sentences and must never become a script.
- No rewards for accent, gender, or name.

For `job` sessions the prompt adds four hiring-specific rules:

- Quantified outcomes only count when the candidate states a baseline, a scope and their own
  contribution; team results they cannot attribute cap at 3.
- Fit is judged against the stated role requirements, never against the prestige of past employers.
- Reasons and skeleton are written in the language of the transcript (Chinese in, Chinese out).
- Age, gender, marital status, ethnicity and other protected attributes are never scored; if
  volunteered, they are ignored.

Objective delivery signals are computed in code, not guessed by the model: word count,
words-per-minute, filler-word count and per-100-word rate. Those numbers are passed into the
prompt as facts.

---

## Data layout

```
data/
├── app.db              SQLite (WAL)
└── videos/
    └── <sessionId>-<position>.webm
```

Back up `data/` and you have backed up everything. To move a cohort to a new machine, copy the
folder and start the server there.

Schema lives in `src/db.js`. Tables: `questions`, `rubric`, `templates`, `template_questions`,
`sessions`, `session_questions`, `answers`, `scores`, `answer_summaries`.

`questions`, `rubric` and `templates` each carry a `kind` column (`'school'` | `'job'`), added by
an idempotent `ALTER TABLE` on boot, so an existing database upgrades in place without losing a
single session. Existing rows default to `school`.

An idempotent `ALTER TABLE` on boot also adds `templates.lock_pool` (`1` = fixed script, skipped by
the bank repair) and `answers.mime`. That mime is replayed as the response `Content-Type`, which is
what lets a voice-only answer (`audio/webm`) play in the same player as a video one.

---

## Deployment

The only real constraint: **`getUserMedia` requires HTTPS** (or `localhost`). Serving this over
plain HTTP on a LAN IP will silently fail to open the camera on most phones.

Options that work:

- **VPS + Caddy/Nginx** with a TLS certificate, proxy to `:3000`. Simplest and cheapest for a class.
- **Docker** — `docker build -t mock-interview . && docker run -p 3000:3000 --env-file .env -v $PWD/data:/app/data mock-interview`
- **Render / Railway / Fly.io** with a persistent volume mounted at `/app/data`.

Not suitable for Vercel, Netlify, or any serverless host: the app needs a writable filesystem for
videos and SQLite.

### Before a real cohort

1. Set a strong `ADMIN_PASSWORD`.
2. Run one full session yourself on an iPhone and one on Android — recording mime types differ
   (`video/mp4` on Safari, `video/webm` on Chromium).
3. Confirm ASR returns sensible English transcripts on a real 90-second answer.
4. Check disk headroom: 90 seconds at 2.5 Mbps is roughly 28 MB per answer.

---

## API surface

Student:

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/sessions` | `{code?, name, studentNo}` → session + questions. `code` is optional; blank means the default room |
| GET | `/api/sessions/:id` | Session status |
| POST | `/api/sessions/:id/answers/:pos` | Raw video body; headers `X-Duration`, `X-Interrupted` |
| POST | `/api/sessions/:id/finish` | Closes the session and starts scoring |
| GET | `/api/sessions/:id/report` | `{status, ready, report}` |
| GET | `/api/media/:session/:file` | Video, supports `Range` |

Teacher (cookie auth via `POST /api/admin/login`):

| Method | Path | Purpose |
|---|---|---|
| GET/POST/PUT/DELETE | `/api/admin/questions[/:id]` | Question bank, scoped by `kind` |
| POST | `/api/admin/questions/import` | Bulk rows, each row carries `kind` |
| GET/POST | `/api/admin/templates` | Templates, each with a `kind` |
| GET/PUT | `/api/admin/rubric?kind=school\|job` | Rubric for that kind |
| GET | `/api/admin/sessions[/:id]` | Records |
| POST | `/api/admin/sessions/:id/rescore` | Re-run AI on a session |
| POST | `/api/admin/scores` | Human score for one dimension |
| GET | `/api/admin/export.csv` | Full export with UTF-8 BOM |

---

## Known limits

- **Transcripts, not transcripts of intent.** If ASR mishears a word, the score reflects what was
  heard. Review the transcript before trusting a low score.
- **Delivery is partly heuristic.** Pace and filler counts are objective; eye contact and posture
  are not measured at all. Use the recording for that.
- **Voice-only mode scores the same as video.** The rubric never penalises a missing camera, so a
  student on audio alone is graded on words and pacing only. Read the recording before ranking
  those candidates against the rest.
- **No proctoring.** One session id is one capability. A determined student could share a link or
  record with a second person in the room. This is a practice tool, not an exam.
- **SQLite + local disk** is deliberate. It is right for one teacher and a few hundred sessions,
  and wrong for anything concurrent at scale.

---

## Layout

```
server.js            HTTP server, routing, scoring queue, CSV export
src/db.js            Schema + helpers (node:sqlite)
src/seed.js          Default rubrics, question banks, templates for both kinds
src/scoring.js       ASR call, delivery metrics, LLM grading prompt
public/              Student entry, interview room, report, teacher console
data/                Runtime state (gitignored)
```

---

MIT licensed. Built to be read and modified by the teacher using it.
