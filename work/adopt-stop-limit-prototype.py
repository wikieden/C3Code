"""One-time update of the prototype's stop wording, in both the HTML and its source script. Do not rerun."""
import pathlib
LIMIT = "少数离开 agent 的系统程序可能找不到。合并或保存前，会再次检查进程和文件。"
pairs = [
  ("const STATUS = {", "const STOP_LIMIT = '<p class=\"small\">" + LIMIT + "</p>';\nconst STATUS = {"),
  ("<p>已确认所有进程都已退出。改动和记录都会保留，没有合并到任何分支。</p></div>", "<p>没有找到仍在运行的进程。改动和记录都会保留，没有合并到任何分支。</p>${STOP_LIMIT}</div>"),
  ("'<p>已确认没有遗留的进程。消息和改动都已保留，没有自动重试任何操作。</p><p class=\"small\">", "'<p>没有找到仍在运行的进程。消息和改动都已保留，没有自动重试任何操作。</p>' + STOP_LIMIT + '<p class=\"small\">"),
  ("box('先确认“后端实现”已经停止','<p>C3Code 重启后，无法确认它的进程是否还在运行。确认之前，不能继续、合并或保存。</p>'",
   "box('先检查“后端实现”的进程','<p>C3Code 重启后，无法确认它的进程是否还在运行。检查后没有找到进程，才能继续、合并或保存。</p>'"),
  ("'<p>已确认进程已经退出，改动也已保留。需要它的后续步骤会先等待。</p>',", "'<p>没有找到仍在运行的进程，改动也已保留。需要它的后续步骤会先等待。</p>' + STOP_LIMIT,"),
  ("确认进程已经停止后，才能显示可靠的改动。", "检查后没有找到仍在运行的进程，才会显示改动。"),
  ("say('没有遗留的进程')", "say('没有找到仍在运行的进程')"),
  ("'会创建 c3/login-rate-limit。不会修改当前分支，", "'保存前会再次检查进程和文件，如果有变化就先停下来，请你处理。会创建 c3/login-rate-limit。不会修改当前分支，"),
]
for name in ("ui-prototype.html", "work/ui-v2-script.js"):
    p = pathlib.Path(name); s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, (name, s.count(old), old[:80])
        s = s.replace(old, new)
    p.write_text(s)
h = pathlib.Path("ui-prototype.html").read_text()
print("in sync:", pathlib.Path("work/ui-v2-script.js").read_text().strip() in h)
