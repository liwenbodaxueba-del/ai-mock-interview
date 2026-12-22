"""Plain-Python checks for core.py — run: python test_core.py (no Streamlit needed)."""

import array
import math
import os
import tempfile
import wave
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="si-test-")
os.environ["SI_DATA_DIR"] = TMP

import core  # noqa: E402  (import after env is set, on purpose)

failures = []


def check(name, cond, extra=""):
    if cond:
        print(f"  ok   {name}")
    else:
        failures.append(name)
        print(f"  FAIL {name} {extra}")


def make_wav(seconds=3.0, silence_after=1.0, rate=16000) -> bytes:
    frames = array.array("h")
    spoken = int((seconds - silence_after) * rate)
    for i in range(spoken):
        frames.append(int(9000 * math.sin(2 * math.pi * 220 * i / rate)))
    frames.extend([0] * int(silence_after * rate))
    buf = Path(TMP) / "tmp.wav"
    with wave.open(str(buf), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(frames.tobytes())
    return buf.read_bytes()


print("catalogue")
cat = core.load_catalogue()
schools = core.school_cascade(cat)
check("school cascade has NUS", "新加坡国立大学" in schools)
check("degree level nested", "硕士研究生" in schools["新加坡国立大学"])
prog = schools["新加坡国立大学"]["硕士研究生"][0]
check("programme points at HCMA template", prog["template"] == "nus_hcma")
check("industries exposed", len(core.industry_map(cat)) >= 1)

tpl, qs, limit, prep = core.session_script(cat, "school", "nus_hcma")
check("HCMA serves all 4 questions", len(qs) == 4, len(qs))
check("HCMA answer limit is 100s", limit == 100, limit)

tpl2, qs2, limit2, _ = core.session_script(cat, "school", None)
check("general school samples 3", len(qs2) == 3, len(qs2))
check("general school limit 90s", limit2 == 90, limit2)

tpl3, qs3, limit3, _ = core.session_script(cat, "job", None)
check("general job samples 3", len(qs3) == 3, len(qs3))
check("job questions are Chinese", any("\u4e00" <= c <= "\u9fff" for c in qs3[0]))

print("audio")
blob = make_wav()
info = core.analyse_wav(blob)
check("duration measured", 2.9 <= info["duration"] <= 3.1, info)
check("peak detected", info["peak"] > 0.1, info["peak"])
check("silence ratio meaningful", 0.2 <= info["silence"] <= 0.45, info["silence"])
check("garbage bytes do not raise", core.analyse_wav(b"not a wav")["duration"] == 0.0)

print("storage")
c = core.connect()
sid = core.create_session(c, track="school", target="新加坡国立大学 · 硕士研究生 · HCMA",
                          template=tpl["name"], name="测试", no="T-1", answer_seconds=100)
scores, reasons, total, percent = core.demo_scores("school", info, "", 100)
check("demo scores in 1..5", all(1 <= v <= 5 for v in scores.values()), scores)
check("total within 20", 0 < total <= 20, total)
core.save_answer(c, sid=sid, position=0, question=qs[0], wav_bytes=blob, analysis=info,
                 transcript="", scores=scores, total=total, percent=percent, reasons=reasons)
answers = core.answers_for(c, sid)
check("answer persisted", len(answers) == 1)
check("audio file written", (core.AUDIO_DIR / answers[0]["audio_file"]).exists())

core.set_human(c, sid, 0, "relevance", 4.5)
check("human score stored", core.answers_for(c, sid)[0]["human"]["relevance"] == 4.5)

core.finish_session(c, sid)
check("session finished", core.get_session(c, sid)["status"] == "finished")

print("export")
csv_bytes = core.export_csv(c)
text = csv_bytes.decode("utf-8-sig")
check("csv has BOM", csv_bytes.startswith(b"\xef\xbb\xbf"))
check("csv has header row", "ai_total" in text.splitlines()[0])
check("csv has our session", "T-1" in text)
zip_bytes = core.export_zip(c)
check("zip non-empty", len(zip_bytes) > 500, len(zip_bytes))

print()
if failures:
    print(f"FAIL — {len(failures)} problem(s): {failures}")
    raise SystemExit(1)
print("PASS — all checks green")
