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

First run creates `data/app.db`, seeds a default rubric, 15 questions across four types, and one
template with invite code **`NUS2027`**.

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

The rubric is data, not code. Edit it in **Teacher console → Rubric**.

Each dimension has a weight and three anchors (score 1, 3, 5) written as *observable behaviour*.
Those anchors are injected verbatim into the grading prompt, so the quality of your anchors is
the quality of your scoring.

Defaults shipped:

| Dimension | Weight | Measures |
|---|---|---|
| Relevance | 25% | Answer in the first 10 seconds, stays on the question |
| Structure | 25% | An audible framework (STAR or four-part) |
| Specificity | 25% | Concrete situation, own actions, measurable result |
| Delivery | 25% | Pace, filler words, lands between 80–90s |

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
| POST | `/api/sessions` | `{code, name, studentNo}` → session + questions |
| GET | `/api/sessions/:id` | Session status |
| POST | `/api/sessions/:id/answers/:pos` | Raw video body; headers `X-Duration`, `X-Interrupted` |
| POST | `/api/sessions/:id/finish` | Closes the session and starts scoring |
| GET | `/api/sessions/:id/report` | `{status, ready, report}` |
| GET | `/api/media/:session/:file` | Video, supports `Range` |

Teacher (cookie auth via `POST /api/admin/login`):

| Method | Path | Purpose |
|---|---|---|
| GET/POST/PUT/DELETE | `/api/admin/questions[/:id]` | Question bank |
| POST | `/api/admin/questions/import` | Bulk rows |
| GET/POST | `/api/admin/templates` | Templates |
| GET/PUT | `/api/admin/rubric` | Rubric |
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
- **No proctoring.** One session id is one capability. A determined student could share a link or
  record with a second person in the room. This is a practice tool, not an exam.
- **SQLite + local disk** is deliberate. It is right for one teacher and a few hundred sessions,
  and wrong for anything concurrent at scale.

---

## Layout

```
server.js            HTTP server, routing, scoring queue, CSV export
src/db.js            Schema + helpers (node:sqlite)
src/seed.js          Default rubric, question bank, template
src/scoring.js       ASR call, delivery metrics, LLM grading prompt
public/              Student entry, interview room, report, teacher console
data/                Runtime state (gitignored)
```

---

MIT licensed. Built to be read and modified by the teacher using it.
