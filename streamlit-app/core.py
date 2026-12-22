"""Core logic for the Streamlit build: catalogue, storage, audio analysis, scoring.

No Streamlit imports here on purpose — everything below can be exercised from a
plain Python process (see test_core.py), which is how this file is verified.
"""

from __future__ import annotations

import csv
import io
import json
import os
import random
import sqlite3
import uuid
import wave
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

APP_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("SI_DATA_DIR") or (APP_DIR / "data"))
AUDIO_DIR = DATA_DIR / "audio"
DB_PATH = DATA_DIR / "si.db"
CATALOGUE_PATH = APP_DIR / "catalogue.json"

# ---------------------------------------------------------------- rubrics

RUBRICS: dict[str, list[dict[str, Any]]] = {
    "school": [
        {"key": "relevance", "name": "Relevance", "weight": 0.25,
         "anchors": "5 = answer lands in the first 10s and stays on the question; 3 = answers but drifts; 1 = off-question"},
        {"key": "structure", "name": "Structure", "weight": 0.25,
         "anchors": "5 = an audible framework (STAR / four-part) with signposting; 3 = order exists but implicit; 1 = free association"},
        {"key": "specificity", "name": "Specificity", "weight": 0.25,
         "anchors": "5 = concrete situation, own actions, measurable result; 3 = concrete but vague on own role; 1 = generic claims"},
        {"key": "delivery", "name": "Delivery", "weight": 0.25,
         "anchors": "5 = steady pace, few fillers, 80-90s; 3 = understandable but rushed or padded; 1 = hard to follow"},
    ],
    "job": [
        {"key": "fit", "name": "岗位匹配", "weight": 0.30,
         "anchors": "5 = 直接对上岗位要求并给出自己的证据；3 = 部分相关；1 = 泛泛而谈"},
        {"key": "outcome", "name": "成果与证据", "weight": 0.30,
         "anchors": "5 = 背景、本人动作、可量化结果与基线齐全；3 = 有结果但缺基线或本人贡献；1 = 只有描述没有结果"},
        {"key": "judgement", "name": "思辨与解题", "weight": 0.20,
         "anchors": "5 = 判断 + 依据 + 边界条件；3 = 有判断缺依据；1 = 无观点"},
        {"key": "communication", "name": "表达与沟通", "weight": 0.20,
         "anchors": "5 = 节奏稳、少口头语、80-90s；3 = 能听懂但拖；1 = 难跟"},
    ],
}

FILLERS_EN = ("um", "uh", "like", "you know", "actually", "basically")
FILLERS_ZH = ("然后", "就是", "那个", "这个", "其实")


# --------------------------------------------------------------- catalogue

def load_catalogue(path: Path | None = None) -> dict[str, Any]:
    p = Path(path or CATALOGUE_PATH)
    return json.loads(p.read_text(encoding="utf-8"))


def school_cascade(cat: dict[str, Any]) -> dict[str, dict[str, list[dict[str, Any]]]]:
    """school -> degree -> [{name, template}]"""
    out: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for row in cat.get("school", []):
        degrees = out.setdefault(row["school"], {})
        for d in row.get("degrees", []):
            degrees.setdefault(d["degree"], []).extend(d.get("programmes", []))
    return out


def industry_map(cat: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    return {row["industry"]: row.get("companies", []) for row in cat.get("industries", [])}


def resolve_template(cat: dict[str, Any], track: str, template_id: str | None) -> dict[str, Any]:
    """Explicit template wins; otherwise the track's general template."""
    templates = cat["templates"]
    if template_id and template_id in templates:
        return templates[template_id]
    fallback = "general_school" if track == "school" else "general_job"
    if fallback not in templates:
        kind = [k for k, v in templates.items() if v["kind"] == track]
        if not kind:
            raise KeyError(f"no template for track {track}")
        fallback = kind[0]
    return templates[fallback]


def session_script(cat: dict[str, Any], track: str, template_id: str | None, seed: str | None = None):
    """Return (template, questions, answer_seconds, prep_seconds)."""
    tpl = resolve_template(cat, track, template_id)
    questions = list(tpl["questions"])
    n = int(tpl.get("sample") or 0)
    if n and n < len(questions):
        rng = random.Random(seed)
        questions = rng.sample(questions, n)
    return tpl, questions, int(tpl["answer_seconds"]), int(tpl.get("prep_seconds", 20))


# ----------------------------------------------------------------- storage

def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def connect(db_path: Path | None = None) -> sqlite3.Connection:
    path = Path(db_path or DB_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          track TEXT NOT NULL,
          target TEXT NOT NULL,
          template TEXT NOT NULL,
          student_name TEXT NOT NULL,
          student_no TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'in_progress',
          answer_seconds INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE TABLE IF NOT EXISTS answers (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          position INTEGER NOT NULL,
          question TEXT NOT NULL,
          audio_file TEXT,
          duration REAL,
          silence REAL,
          peak REAL,
          transcript TEXT,
          scores TEXT,
          total REAL,
          percent REAL,
          reasons TEXT,
          human TEXT,
          note TEXT,
          created_at TEXT NOT NULL,
          UNIQUE (session_id, position)
        );
        """
    )
    conn.commit()
    return conn


def create_session(conn, *, track, target, template, name, no, answer_seconds) -> str:
    sid = uuid.uuid4().hex[:10]
    conn.execute(
        "INSERT INTO sessions (id, track, target, template, student_name, student_no, answer_seconds, created_at)"
        " VALUES (?,?,?,?,?,?,?,?)",
        (sid, track, target, template, name, no, answer_seconds, now_iso()),
    )
    conn.commit()
    return sid


def get_session(conn, sid: str):
    row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
    return dict(row) if row else None


def list_sessions(conn) -> list[dict]:
    rows = conn.execute("SELECT * FROM sessions ORDER BY created_at DESC").fetchall()
    return [dict(r) for r in rows]


def answers_for(conn, sid: str) -> list[dict]:
    rows = conn.execute("SELECT * FROM answers WHERE session_id = ? ORDER BY position", (sid,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["scores"] = json.loads(d["scores"]) if d.get("scores") else {}
        d["reasons"] = json.loads(d["reasons"]) if d.get("reasons") else {}
        d["human"] = json.loads(d["human"]) if d.get("human") else {}
        out.append(d)
    return out


def save_answer(conn, *, sid, position, question, wav_bytes, analysis, transcript, scores, total, percent, reasons, note=""):
    aid = uuid.uuid4().hex[:10]
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    fname = f"{sid}-{position}.wav"
    (AUDIO_DIR / fname).write_bytes(wav_bytes)
    conn.execute(
        "INSERT OR REPLACE INTO answers (id, session_id, position, question, audio_file, duration, silence, peak,"
        " transcript, scores, total, percent, reasons, note, created_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (aid, sid, position, question, fname, analysis["duration"], analysis["silence"],
         analysis["peak"], transcript or "", json.dumps(scores, ensure_ascii=False),
         total, percent, json.dumps(reasons, ensure_ascii=False), note, now_iso()),
    )
    conn.commit()
    return aid


def finish_session(conn, sid: str):
    conn.execute("UPDATE sessions SET status='finished', finished_at=? WHERE id=?", (now_iso(), sid))
    conn.commit()


def set_human(conn, sid: str, position: int, dimension: str, value: float | None):
    row = conn.execute("SELECT human FROM answers WHERE session_id=? AND position=?", (sid, position)).fetchone()
    if not row:
        return
    human = json.loads(row["human"]) if row["human"] else {}
    if value is None:
        human.pop(dimension, None)
    else:
        human[dimension] = float(value)
    conn.execute("UPDATE answers SET human=? WHERE session_id=? AND position=?",
                 (json.dumps(human, ensure_ascii=False), sid, position))
    conn.commit()


def set_note(conn, sid: str, position: int, note: str):
    conn.execute("UPDATE answers SET note=? WHERE session_id=? AND position=?", (note, sid, position))
    conn.commit()


# ------------------------------------------------------------------ audio

def analyse_wav(blob: bytes) -> dict[str, float]:
    """Duration, peak and silence ratio. Tolerates truncated uploads."""
    try:
        with wave.open(io.BytesIO(blob)) as w:
            frames, rate = w.getnframes(), w.getframerate()
            width, channels = w.getsampwidth(), w.getnchannels()
            raw = w.readframes(frames)
    except Exception:
        return {"duration": 0.0, "peak": 0.0, "silence": 0.0}
    if not rate:
        return {"duration": 0.0, "peak": 0.0, "silence": 0.0}
    duration = frames / float(rate)
    if width != 2 or not raw:
        return {"duration": round(duration, 2), "peak": 0.0, "silence": 0.0}
    import array
    import math

    samples = array.array("h")
    samples.frombytes(raw[: len(raw) - (len(raw) % 2)])
    if channels > 1:
        samples = samples[::channels]
    peak = max((abs(s) for s in samples), default=0) / 32768.0
    window = max(1, int(rate / 33))  # ~30 ms
    quiet = 0
    total = 0
    for i in range(0, len(samples) - window, window):
        chunk = samples[i:i + window]
        rms = math.sqrt(sum(s * s for s in chunk) / len(chunk)) / 32768.0
        total += 1
        if rms < 0.01:
            quiet += 1
    silence = (quiet / total) if total else 0.0
    return {"duration": round(duration, 2), "peak": round(peak, 4), "silence": round(silence, 3)}


def fillers(text: str) -> int:
    low = (text or "").lower()
    return sum(low.count(f) for f in FILLERS_EN) + sum((text or "").count(f) for f in FILLERS_ZH)


def demo_scores(track: str, analysis: dict, transcript: str, limit: int) -> tuple[dict, dict, float, float]:
    """Transparent, measurable-only fallback so the flow works without any API key."""
    dur = analysis["duration"]
    silence = analysis["silence"]
    peak = analysis["peak"]
    ratio = dur / limit if limit else 0
    loud = peak > 0.02
    if not loud:
        base = 1
    elif 0.6 <= ratio <= 1.05 and silence < 0.55:
        base = 4
    elif 0.35 <= ratio <= 1.2:
        base = 3
    else:
        base = 2
    dims = [d["key"] for d in RUBRICS[track]]
    scores = {}
    reasons = {}
    for i, key in enumerate(dims):
        value = base if i < len(dims) - 1 else base
        scores[key] = float(max(1, min(5, value)))
        reasons[key] = (
            "演示模式（未配置转写与评分模型）：按录音时长、音量与静音占比估计，"
            "不代表内容质量，须人工复核"
        )
    total, percent = weighted_total(track, scores)
    return scores, reasons, total, percent


def weighted_total(track: str, scores: dict) -> tuple[float, float]:
    rubric = RUBRICS[track]
    total = sum(float(scores.get(d["key"], 0)) * 5 * d["weight"] for d in rubric)
    return round(total, 1), round(total / 20 * 100, 1)


# ---------------------------------------------------------------- AI calls

def secret(key: str, default: str = "") -> str:
    val = os.environ.get(key, "")
    if val:
        return val
    try:  # Streamlit secrets, when present
        import streamlit as st  # noqa: PLC0415

        return str(st.secrets.get(key, default))
    except Exception:
        return default


def transcribe(wav_bytes: bytes, language: str) -> str:
    key = secret("ASR_API_KEY")
    if not key:
        return ""
    base = secret("ASR_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = secret("ASR_MODEL", "whisper-1")
    try:
        r = requests_post(
            f"{base}/audio/transcriptions",
            headers={"Authorization": f"Bearer {key}"},
            files={"file": ("answer.wav", wav_bytes, "audio/wav")},
            data={"model": model, "language": language},
            timeout=180,
        )
        return (r.get("text") or "").strip()
    except Exception as exc:  # surface, never crash the room
        return f"[转写失败：{exc}]"


def requests_post(url, **kwargs):
    import requests

    resp = requests.post(url, **kwargs)
    resp.raise_for_status()
    return resp.json()


def llm_scores(track: str, question: str, transcript: str, limit: int) -> tuple[dict, dict, float, float] | None:
    key = secret("LLM_API_KEY")
    if not key or not transcript or transcript.startswith("[转写失败"):
        return None
    base = secret("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = secret("LLM_MODEL", "gpt-4o-mini")
    rubric = RUBRICS[track]
    dims = "\n".join(
        f"- {d['key']} ({d['name']}, weight {int(d['weight']*100)}%): {d['anchors']}" for d in rubric
    )
    prompt = (
        f"You are grading a mock interview answer for a '{track}' interview.\n"
        f"Question: {question}\nAnswer limit: {limit}s\n\nRubric:\n{dims}\n\n"
        "Rules: integer scores 1-5 per dimension; every deduction must quote a verbatim fragment; "
        "a dimension with no evidence scores 1 with reason 'Not addressed'; no credit for accent, gender, name.\n"
        'Return JSON only: {"scores":{"<key>":<int>},"reasons":{"<key>":"<=20 words"}}'
    )
    try:
        r = requests_post(
            f"{base}/chat/completions",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json={
                "model": model,
                "temperature": 0.2,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": prompt},
                    {"role": "user", "content": f"Transcript:\n{transcript}"},
                ],
            },
            timeout=180,
        )
        content = r["choices"][0]["message"]["content"]
        data = json.loads(content)
        scores = {k: float(max(1, min(5, int(v)))) for k, v in data["scores"].items() if k in {d["key"] for d in rubric}}
        reasons = {k: str(v) for k, v in (data.get("reasons") or {}).items()}
        total, percent = weighted_total(track, scores)
        return scores, reasons, total, percent
    except Exception:
        return None


def score_answer(track: str, question: str, wav_bytes: bytes, limit: int) -> dict:
    analysis = analyse_wav(wav_bytes)
    language = "zh" if track == "job" else "en"
    transcript = transcribe(wav_bytes, language)
    ai = llm_scores(track, question, transcript, limit)
    if ai:
        scores, reasons, total, percent = ai
        mode = "llm"
    else:
        scores, reasons, total, percent = demo_scores(track, analysis, transcript, limit)
        mode = "demo"
    note = ""
    if analysis["duration"] > limit + 2:
        note = f"超时：{analysis['duration']:.0f}s > {limit}s"
    return {
        "analysis": analysis,
        "transcript": transcript,
        "scores": scores,
        "reasons": reasons,
        "total": total,
        "percent": percent,
        "mode": mode,
        "note": note,
    }


# ----------------------------------------------------------------- export

def rows_for_export(conn) -> list[dict]:
    out = []
    for s in list_sessions(conn):
        answers = answers_for(conn, s["id"])
        for a in answers:
            human = a["human"] or {}
            human_total = (
                round(sum(human.get(d["key"], 0) * 5 * d["weight"] for d in RUBRICS[s["track"]]), 1)
                if human else ""
            )
            out.append({
                "session": s["id"],
                "name": s["student_name"],
                "no": s["student_no"],
                "track": s["track"],
                "target": s["target"],
                "status": s["status"],
                "started": s["created_at"],
                "position": a["position"] + 1,
                "question": a["question"],
                "duration_s": a["duration"],
                "overtime": "Y" if a["note"].startswith("超时") else "",
                "transcript": (a["transcript"] or "").replace("\n", " "),
                "ai_total": a["total"],
                "ai_percent": a["percent"],
                "human_total": human_total,
                "note": a["note"],
            })
    return out


def export_csv(conn) -> bytes:
    rows = rows_for_export(conn)
    fields = list(rows[0].keys()) if rows else [
        "session", "name", "no", "track", "target", "status", "started", "position",
        "question", "duration_s", "overtime", "transcript", "ai_total", "ai_percent",
        "human_total", "note",
    ]
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=fields)
    writer.writeheader()
    writer.writerows(rows)
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def export_zip(conn) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("scores.csv", export_csv(conn))
        for f in sorted(AUDIO_DIR.glob("*.wav")):
            z.write(f, arcname=f"audio/{f.name}")
    return buf.getvalue()
