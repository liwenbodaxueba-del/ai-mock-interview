"""Headless UI checks with Streamlit's AppTest: the app must render without exceptions.

Run: streamlit run is NOT needed — python test_ui.py
"""

import os
import tempfile

os.environ.setdefault("SI_DATA_DIR", tempfile.mkdtemp(prefix="si-ui-"))

from streamlit.testing.v1 import AppTest  # noqa: E402

failures = []


def check(name, cond, extra=""):
    if cond:
        print(f"  ok   {name}")
    else:
        failures.append(name)
        print(f"  FAIL {name} {extra}")


print("entry page")
at = AppTest.from_file("app.py", default_timeout=60).run()
check("no exception on boot", not at.exception, [str(e) for e in at.exception])
check("has school track radio", len(at.radio) >= 2, len(at.radio))
check("three cascade selects exist", len(at.selectbox) == 3, len(at.selectbox))
check("name field present", any("姓名" in (i.label or "") for i in at.text_input))

print("job track")
at.radio[1].set_value("求职 · Job").run()
check("job renders without exception", not at.exception, [str(e) for e in at.exception])
check("job shows two selects", len(at.selectbox) == 2, len(at.selectbox))

print("teacher gate")
at.radio[0].set_value("教师台").run()
check("teacher gate renders", not at.exception, [str(e) for e in at.exception])
check("password box present", any("教师密码" in (i.label or "") for i in at.text_input), [i.label for i in at.text_input])

print()
if failures:
    print(f"FAIL — {len(failures)} problem(s): {failures}")
    raise SystemExit(1)
print("PASS — UI renders clean")
