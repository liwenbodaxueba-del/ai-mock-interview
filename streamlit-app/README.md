# AI Mock Interview · Streamlit 语音版

**线上地址：<https://hcma-mock-interview.streamlit.app>**（Streamlit Community Cloud，免费、自带 HTTPS，手机可直接开）

同一套模拟面试逻辑的 Python / Streamlit 版本，为**免费公网托管**而做。

和仓库根目录那个 Node 版的区别只有一处，但很关键：

| | Node 版（`..`） | 这一版 |
|---|---|---|
| 录制 | 录像（video/webm、mp4），存档 | **只有声音**（WAV，`st.audio_input`） |
| 镜头 | 录像里能看到 | **实时自视画面**，不录制、不保存、不上传 |
| 托管 | 自己找机器，需要 HTTPS | Streamlit Community Cloud，免费、自带 HTTPS |
| 存储 | 自己的磁盘，长期保存 | 临时磁盘，重启/重新部署清空（有导出） |

面试间右侧有一个「摄像头自视」：默认打开，学生能看见自己的镜头感和表情，方便当场调整；
这个画面只走浏览器本地预览（`getUserMedia`），一帧都不离开设备，题目切换或关掉开关即释放。
它不参与评分，也不进导出——评分和存档用的始终是那道音频题。

Streamlit 没有视频录制控件，第三方 WebRTC 组件在 Community Cloud 的 iframe 里也拿不到摄像头权限，
所以这一版是**语音版**：练的是内容、结构、节奏、时长。要看表情、姿态、镜头感的完整录像，用 Node 版。

---

## 本地跑

```bash
cd streamlit-app
python -m venv .venv && .venv\Scripts\activate      # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
streamlit run app.py
```

打开 http://localhost:8501 。不配任何 key 也能走完全流程，分数是 demo 模式（只按录音时长、
音量、静音占比估计，并明确标注），用于先跑通体验。

## 部署到 Streamlit Community Cloud（免费）

1. 把本仓库推到 GitHub（本目录已在仓库里）。
2. 打开 https://share.streamlit.io → **New app** → 选仓库和分支。
3. **Main file path** 填 `streamlit-app/app.py`。
4. 点 **Advanced settings → Secrets**，粘贴：

   ```toml
   ADMIN_PASSWORD = "换成你自己的密码"

   # 可选：接上转写与评分（任何 OpenAI 兼容端点都行）
   ASR_BASE_URL = "https://api.openai.com/v1"
   ASR_API_KEY = "sk-..."
   ASR_MODEL = "whisper-1"
   LLM_BASE_URL = "https://api.openai.com/v1"
   LLM_API_KEY = "sk-..."
   LLM_MODEL = "gpt-4o-mini"
   ```

5. Deploy。几分钟后得到 `https://<你的子域名>.streamlit.app`，手机、平板都能打开，麦克风可用
   （Community Cloud 是 HTTPS，满足 `getUserMedia` 的安全上下文要求）。

不填 `ADMIN_PASSWORD` 时教师台用默认密码 `test-pass-123`（页面上不会显示提示）。正式给学生用之前建议在
Secrets 里改掉：知道这个默认值的人，打开「教师台」就能看到全部录音和评分。

### 部署后必须知道的两件事

- **磁盘是临时的。** 应用重启、重新部署、平台迁移都会把数据库和录音清回仓库里那一版。
  教师台「导出」页可以随时下载 CSV + 全部录音压缩包，请定期导。
- **无访问会自动休眠。** 闲置一段时间后进睡眠页，访问者点「Yes, get this app back up!」唤醒即可。

## 录入学校 / 行业

改 `catalogue.json`，push 之后 Community Cloud 自动重新部署：

```json
{
  "templates": {
    "nus_hcma": { "kind": "school", "prep_seconds": 30, "answer_seconds": 100,
                  "sample": 0, "questions": ["...四题..."] }
  },
  "school": [
    { "school": "新加坡国立大学",
      "degrees": [{ "degree": "硕士研究生",
                    "programmes": [{ "name": "人力资本管理与分析理学（…）", "template": "nus_hcma" }] }] }
  ],
  "industries": [
    { "industry": "互联网", "companies": [{ "name": "字节跳动", "template": null }] }
  ]
}
```

- `sample: 0` = 固定脚本（全题按顺序出）；`sample: 3` = 从题池随机抽 3 题。
- `template: null` 或没录入 → 落到该通道的通用模板（`general_school` / `general_job`）。
- 目前已经录好：新加坡国立大学 / 硕士研究生 / 人力资本管理与分析理学（NUS HCMA 四题、每题 100 秒）。

## 教师台

右上角切「教师台」→ 输密码：

- **记录**：每场面试的逐题录音、转写、四维 AI 分与理由；同一行右侧是人工分滑杆与点评，两者并列不覆盖。
- **导出**：CSV（含 AI 与人工分）+ 全部 WAV 的 zip。

## 评分的两套口径

| 通道 | 维度与权重 |
|---|---|
| 学校申请 | Relevance / Structure / Specificity / Delivery，各 25% |
| 求职 | 岗位匹配 30% / 成果与证据 30% / 思辨与解题 20% / 表达与沟通 20% |

每题 1–5 分，`total = Σ(score × 5 × weight)`，满分 20，另给百分制。

## 这一版做不到的

- **不录视频。** 只有摄像头自视，没有画面存档；关掉自视也能正常录音。
- **不能强制停录。** Streamlit 的录制控件没有服务端停止能力；倒计时是页面里的提示，
  提交后按录音的实际时长判定是否超时（超过上限 +2 秒标「超时」，不作废）。
- **没有防作弊。** 看不到页面是否切换、是否有人代答。这是练习工具，不是监考系统。

## 自测

```bash
python test_core.py   # 24 项：目录解析、WAV 分析、落库、人工分、CSV/ZIP 导出
python test_ui.py      # 8 项：用 Streamlit AppTest 跑真实脚本，三个界面无异常
```
