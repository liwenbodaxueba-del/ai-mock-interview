"""Streamlit build of the AI mock interview trainer.

Voice-first by design: Streamlit has no video recorder, so each question is
answered into the microphone and stored as a WAV file. Everything else — the
timed rhythm, the rubric, immediate scoring, the teacher's human override and
the export — is the same as the Node version.
"""

from __future__ import annotations

import json

import streamlit as st
from streamlit.components.v1 import html as st_html

import core

st.set_page_config(page_title="AI Mock Interview · 语音版", page_icon="🎤", layout="wide")

CSS = """
<style>
  .qcard {border:1px solid #2b3242;border-radius:14px;padding:18px 20px;background:#12161f;}
  .qtext {font-size:20px;line-height:1.5;margin:6px 0 0 0;}
  .meta {color:#93a0b5;font-size:13px;}
  .pill {display:inline-block;padding:2px 10px;border-radius:999px;background:#1d2430;color:#c7d2e5;font-size:12px;margin-right:8px;}
  .big {font-size:34px;font-weight:700;}
</style>
"""
st.markdown(CSS, unsafe_allow_html=True)


@st.cache_resource
def conn():
    return core.connect()


def catalogue():
    return core.load_catalogue()


def state(key, default=None):
    if key not in st.session_state:
        st.session_state[key] = default
    return st.session_state[key]


def countdown(seconds: int, caption: str, key: str):
    """A purely visual timer. It cannot stop the recorder — the duration is measured after upload."""
    st_html(
        f"""
        <div style="font:600 13px/1.4 -apple-system,Segoe UI,sans-serif;color:#93a0b5;
                    border:1px solid #2b3242;border-radius:12px;padding:10px 14px;background:#12161f">
          {caption}
          <span id="t-{key}" style="font-size:22px;color:#f2f5fa;margin-left:8px;font-variant-numeric:tabular-nums">
            {seconds}
          </span>
          <span style="color:#5f6b80">s</span>
        </div>
        <script>
          var left = {seconds};
          var el = document.getElementById("t-{key}");
          var iv = setInterval(function () {{
            left -= 1;
            if (left <= 0) {{ el.textContent = "0"; el.style.color = "#f87171"; clearInterval(iv); return; }}
            el.textContent = left;
            if (left <= 10) el.style.color = "#fbbf24";
          }}, 1000);
        </script>
        """,
        height=64,
    )


def self_view(pos: int, height: int = 210):
    """Live camera preview only: no recorder, no upload, no file. Tracks die with the iframe."""
    st_html(
        f"""
        <div style="position:relative;border:1px solid #2b3242;border-radius:14px;overflow:hidden;
                    background:#0b0e14;height:{height}px">
          <video id="cam-{pos}" autoplay playsinline muted
                 style="width:100%;height:100%;object-fit:cover;transform:scaleX(-1);display:block"></video>
          <div id="say-{pos}"
               style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
                      text-align:center;padding:10px;font:500 12px/1.5 -apple-system,Segoe UI,sans-serif;
                      color:#93a0b5">
            正在打开摄像头…
          </div>
        </div>
        <script>
          var v = document.getElementById("cam-{pos}");
          var say = document.getElementById("say-{pos}");
          function fail(msg) {{ say.innerHTML = msg; say.style.display = "flex"; }}
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {{
            fail("这个地址拿不到摄像头。<br>需要 HTTPS，或 localhost。");
          }} else {{
            navigator.mediaDevices.getUserMedia({{ video: {{ width: 640, height: 480 }}, audio: false }})
              .then(function (stream) {{
                v.srcObject = stream;
                say.style.display = "none";
              }})
              .catch(function (e) {{
                var hint = e && e.name === "NotAllowedError"
                  ? "摄像头被拒绝：点地址栏左侧的图标允许摄像头，再刷新。"
                  : "没找到可用摄像头（" + (e && e.name ? e.name : "unknown") + "）。";
                fail(hint);
              }});
          }}
        </script>
        """,
        height=height + 4,
    )


def header():
    left, right = st.columns([3, 1])
    with left:
        st.markdown("### 🎤 AI Mock Interview <span class='meta'>· 语音版</span>", unsafe_allow_html=True)
    with right:
        role = st.radio("身份", ["学生", "教师台"], horizontal=True, label_visibility="collapsed")
    return role


# ------------------------------------------------------------------- entry

def page_entry():
    cat = catalogue()
    schools = core.school_cascade(cat)
    industries = core.industry_map(cat)

    st.markdown("#### 选择你在准备什么")
    track_label = st.radio("通道", ["学校申请 · School", "求职 · Job"], horizontal=True)
    track = "school" if track_label.startswith("学校") else "job"

    template_id = None
    target_label = "通用 · 升学" if track == "school" else "通用 · 求职"

    if track == "school":
        c1, c2, c3 = st.columns(3)
        school = c1.selectbox("学校 School", ["通用 · 学校不限"] + list(schools.keys()))
        degrees = list(schools.get(school, {}).keys()) if school in schools else []
        # one known degree means nothing to choose — pick it and let them override
        degree = c2.selectbox("学位 Degree", ["通用 · 学位不限"] + degrees,
                              index=1 if len(degrees) == 1 else 0)
        programmes = schools.get(school, {}).get(degree, []) if school in schools else []
        prog_names = [p["name"] for p in programmes]
        programme = c3.selectbox("专业 Programme", ["通用 · 专业不限"] + prog_names,
                                 index=1 if len(prog_names) == 1 else 0)
        if school in schools and degree in schools[school] and programme in prog_names:
            chosen = next(p for p in programmes if p["name"] == programme)
            template_id = chosen.get("template")
            target_label = f"{school} · {degree} · {programme}"
        elif school in schools:
            target_label = f"{school} · {degree or '通用'}"
        st.caption("没录入的组合保持「通用」，直接进通用升学面试（随机抽 3 题 / 90 秒）。")
    else:
        c1, c2 = st.columns(2)
        industry = c1.selectbox("行业 Industry", ["通用 · 行业不限"] + list(industries.keys()))
        companies = industries.get(industry, []) if industry in industries else []
        names = [c["name"] for c in companies]
        company = c2.selectbox("公司 Company", ["通用 · 公司不限"] + names,
                               index=1 if len(names) == 1 else 0)
        if industry in industries and company in names:
            chosen = next(c for c in companies if c["name"] == company)
            template_id = chosen.get("template")
            target_label = f"{industry} · {company}"
        st.caption("没录入的行业/公司保持「通用」，直接进通用求职面试（随机抽 3 题 / 90 秒）。")

    plan_tpl, plan_qs, plan_limit, plan_prep = core.session_script(cat, track, template_id)
    st.info(f"这场面试：**{len(plan_qs)} 题** · 准备 {plan_prep}s · 每题上限 {plan_limit}s（{plan_tpl['name']}）")

    with st.form("entry"):
        st.markdown("#### 你的信息")
        n1, n2 = st.columns(2)
        name = n1.text_input("姓名 Full name", placeholder="写你申请材料上的名字")
        no = n2.text_input("学号 / 候选人编号 ID", placeholder="老师用来对记录")
        go = st.form_submit_button("进入面试间 →", type="primary", use_container_width=True)

    if go:
        if not name.strip() or not no.strip():
            st.error("姓名和编号都要填，否则老师对不上你的录像。")
            return
        c = conn()
        tpl, questions, answer_seconds, prep = core.session_script(cat, track, template_id)
        sid = core.create_session(
            c, track=track, target=target_label, template=tpl["name"],
            name=name.strip(), no=no.strip(), answer_seconds=answer_seconds,
        )
        st.session_state.update(
            sid=sid, track=track, questions=questions, answer_seconds=answer_seconds,
            prep=prep, stage="room",
        )
        st.rerun()


# -------------------------------------------------------------------- room

def page_room():
    sid = st.session_state.get("sid")
    if not sid:
        st.warning("先在上面填信息。")
        return
    c = conn()
    sess = core.get_session(c, sid)
    if not sess:
        st.error("会话不存在。")
        return
    answers = core.answers_for(c, sid)
    done = {a["position"] for a in answers}
    questions = st.session_state.get("questions") or []
    limit = sess["answer_seconds"]
    prep = st.session_state.get("prep", 20)
    pos = next((i for i in range(len(questions)) if i not in done), None)

    st.markdown(
        f"<span class='pill'>{sess['target']}</span><span class='pill'>{sess['template']}</span>"
        f"<span class='pill'>{len(questions)} 题 · 准备 {prep}s · 上限 {limit}s</span>",
        unsafe_allow_html=True,
    )

    if pos is None:
        st.success("所有题目都录完了。")
        if st.button("提交并给出评分 →", type="primary"):
            with st.spinner("正在转写与评分…"):
                core.finish_session(c, sid)
            st.session_state.stage = "report"
            st.rerun()
        return

    st.progress((len(done)) / len(questions), text=f"进度 {len(done)} / {len(questions)} 题")
    q = questions[pos]

    left, right = st.columns([2.6, 1], gap="large")

    with left:
        st.markdown(
            f"<div class='qcard'><div class='meta'>第 {pos+1} / {len(questions)} 题 · 限时 {limit} 秒</div>"
            f"<p class='qtext'>{q}</p></div>",
            unsafe_allow_html=True,
        )

        countdown(prep, "准备时间，倒计时结束就开始说也可以提前：", key=f"prep{pos}")
        st.caption("规则：一次成型，没有重录；超时会标注，但不会作废。别切走页面。")

        audio = st.audio_input("开始回答", key=f"rec_{sid}_{pos}")
        st.caption("点了 Record 一直停在 00:00？是浏览器没给麦克风权限——点地址栏左侧的图标允许麦克风后刷新。"
                   "手机必须走 HTTPS（Streamlit Cloud 自带），本地用 localhost 也行。")
        if audio is not None:
            blob = audio.getvalue()
            info = core.analyse_wav(blob)
            over = info["duration"] > limit + 2
            m1, m2, m3 = st.columns(3)
            m1.metric("时长", f"{info['duration']:.0f} s")
            m2.metric("静音占比", f"{info['silence']*100:.0f}%")
            m3.metric("状态", "超时" if over else "正常")
            st.audio(blob, format="audio/wav")
            if st.button("提交本题", type="primary"):
                with st.spinner("保存并评分…"):
                    result = core.score_answer(sess["track"], q, blob, limit)
                    core.save_answer(
                        c, sid=sid, position=pos, question=q, wav_bytes=blob,
                        analysis=result["analysis"], transcript=result["transcript"],
                        scores=result["scores"], total=result["total"], percent=result["percent"],
                        reasons=result["reasons"], note=result["note"],
                    )
                    if len(done) + 1 >= len(questions):
                        core.finish_session(c, sid)
                        st.session_state.stage = "report"
                st.rerun()

    with right:
        st.markdown("**摄像头自视**")
        watching = st.toggle("打开摄像头", value=True, key="selfview_on",
                             help="只看自己练镜头感用，不录制、不上传")
        if watching:
            self_view(pos)
            st.caption("画面只在你自己的浏览器里，不录制、不保存、不上传。")
        else:
            st.caption("关掉也能正常录音，只是看不到自己。")

    if answers:
        with st.expander("已完成的题", expanded=False):
            for a in answers:
                st.write(f"第 {a['position']+1} 题 · {a['duration']:.0f}s · {a['total']} 分{(' · ' + a['note']) if a['note'] else ''}")


# ------------------------------------------------------------------ report

def render_report(sess, answers, editable: bool):
    c = conn()
    mode = "demo"
    for a in answers:
        if (a["transcript"] or "").strip():
            mode = "ai"
    if mode == "demo":
        st.info("演示模式：没有配置转写/评分模型，分数只按录音时长、音量与静音占比估计，"
                "不代表内容质量，请以人工评分为准。")
    else:
        st.caption("AI 评分由 Rubric 逐维度给出；人工分保存在同一行，两者并列，互不覆盖。")

    total_ai = round(sum(a["total"] for a in answers) / max(1, len(answers)), 1)
    total_human_vals = [
        sum(a["human"].get(d["key"], 0) * 5 * d["weight"] for d in core.RUBRICS[sess["track"]])
        for a in answers if a["human"]
    ]
    k1, k2, k3 = st.columns(3)
    k1.metric("AI 均分", f"{total_ai} / 20")
    k2.metric("AI 百分制", f"{round(total_ai/20*100)}")
    k3.metric("人工均分", f"{round(sum(total_human_vals)/len(total_human_vals),1)} / 20" if total_human_vals else "—")

    for a in answers:
        st.markdown(f"**第 {a['position']+1} 题** · {a['duration']:.0f}s · {a['note'] or '按时'}")
        st.caption(a["question"])
        fname = core.AUDIO_DIR / (a["audio_file"] or "")
        if a["audio_file"] and fname.exists():
            st.audio(fname.read_bytes(), format="audio/wav")
        if (a["transcript"] or "").strip():
            with st.expander("转写文本"):
                st.write(a["transcript"])
        rows = []
        for d in core.RUBRICS[sess["track"]]:
            rows.append({
                "维度": f"{d['name']}（{int(d['weight']*100)}%）",
                "AI": a["scores"].get(d["key"], "—"),
                "理由": a["reasons"].get(d["key"], ""),
                "人工": a["human"].get(d["key"], ""),
            })
        st.table(rows)
        if editable:
            rubric = core.RUBRICS[sess["track"]]
            vals = {}
            cols = st.columns(len(rubric))
            for col, d in zip(cols, rubric):
                cur = a["human"].get(d["key"])
                vals[d["key"]] = col.slider(
                    d["name"], 1.0, 5.0, float(cur) if cur else 3.0, 0.5,
                    key=f"h_{sess['id']}_{a['position']}_{d['key']}",
                )
            note = st.text_input("点评", value=a["note"] or "",
                                 key=f"n_{sess['id']}_{a['position']}",
                                 placeholder="给学生的具体建议，会保存并出现在导出里")
            if st.button("保存本场人工分", key=f"save_{sess['id']}_{a['position']}"):
                for key, value in vals.items():
                    core.set_human(c, sess["id"], a["position"], key, value)
                core.set_note(c, sess["id"], a["position"], note)
                st.success("已保存，人工分与 AI 分并列存放。")
                st.rerun()
        st.divider()


def page_report():
    sid = st.session_state.get("sid")
    c = conn()
    sess = core.get_session(c, sid) if sid else None
    if not sess:
        st.warning("没有可看的会话。")
        return
    st.markdown(f"#### 结果 · {sess['student_name']}（{sess['student_no']}）")
    st.caption(f"{sess['target']} · {sess['template']} · {sess['status']}")
    render_report(sess, core.answers_for(c, sid), editable=False)
    if st.button("再练一次"):
        for k in ("sid", "stage", "questions", "track", "answer_seconds", "prep"):
            st.session_state.pop(k, None)
        st.rerun()


# ----------------------------------------------------------------- teacher

def page_teacher():
    expected = core.secret("ADMIN_PASSWORD") or "test-pass-123"

    if not st.session_state.get("teacher_ok"):
        pwd = st.text_input("教师密码", type="password")
        if st.button("进入", type="primary"):
            if pwd == expected:
                st.session_state.teacher_ok = True
                st.rerun()
            else:
                st.error("密码不对。")
        return

    st.info("注意：Streamlit Community Cloud 的磁盘是临时的，应用重启或重新部署会清空记录与录音。"
            "请定期用下面的「导出」把 CSV 和录音压缩包下载到本地。")

    c = conn()
    sessions = core.list_sessions(c)
    tab1, tab2 = st.tabs([f"记录（{len(sessions)}）", "导出"])

    with tab1:
        if not sessions:
            st.write("还没有人面试。")
        else:
            labels = {
                f"{s['student_name']} · {s['student_no']} · {s['target']} · {s['created_at'][5:16]}": s["id"]
                for s in sessions
            }
            pick = st.selectbox("选择一场面试", list(labels.keys()))
            sess = core.get_session(c, labels[pick])
            answers = core.answers_for(c, labels[pick])
            st.markdown(f"##### {sess['student_name']}（{sess['student_no']}）")
            st.caption(f"{sess['target']} · {sess['template']} · {sess['status']}")
            render_report(sess, answers, editable=True)

    with tab2:
        st.write("CSV 是全部评分的明细（含 AI 与人工分）；压缩包额外带上所有 WAV 录音。")
        st.download_button("下载 CSV", core.export_csv(c), file_name="interview_scores.csv", mime="text/csv")
        st.download_button("下载全部（CSV + 录音）", core.export_zip(c),
                           file_name="interview_export.zip", mime="application/zip")


# --------------------------------------------------------------------- main

def main():
    role = header()
    if role == "教师台":
        page_teacher()
        return

    stage = state("stage", "entry")
    if stage == "entry":
        page_entry()
    elif stage == "room":
        page_room()
    else:
        page_report()

    st.divider()
    st.caption("数据只存在这台应用自己的磁盘上；Streamlit 免费版重启会清空，请老师定期导出。"
               "本工具用于练习，不是监考系统。")


if __name__ == "__main__":
    main()
