"""One-time update: "stopped" means no running processes were found, and the limit is explained. Do not rerun."""
import pathlib
R = "work/m1-collab/results/M1-SIM-REPORT.md"
def edit(name, pairs):
    p = pathlib.Path(name); s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, (name, s.count(old), old[:80])
        s = s.replace(old, new)
    p.write_text(s)

edit("ui-design.md", [
  ("> 日期：2026-11-30。状态：**已采用（2026-11-30）**。这是第 2 版，已参考 Orca 和 T3 Code 改进。",
   "> 日期：2026-11-30，2026-12-01 更新。状态：**已采用（2026-11-30）**。这是第 2 版，已参考 Orca 和 T3 Code 改进。**2026-12-01 修改了「已停止」和「已中断」的含义**，见 4.3.1。"),
  ("| 有真实结果时，才能写「已停止」「已验证」等结论 |",
   "| 有真实结果时，才能写「已停止」「已验证」等结论。「已停止」表示**没有找到**仍在运行的进程，不能写成「已确认全部退出」 |"),
  ("| 已停止 | 由用户或限制规则停止 |", "| 已停止 | 由用户或限制规则停止，并且检查后没有找到仍在运行的进程（见 4.3.1）。**不保证所有进程都已退出** |"),
  ("| 已中断 | 已确认进程退出，但任务没有完成；不会自动重试 |",
   "| 已中断 | 任务没有完成，并且检查后没有找到仍在运行的进程（见 4.3.1）；不会自动重试。**不保证所有进程都已退出** |"),
  ("**只有确认进程已经退出，才能显示「已停止」**；否则显示「正在停止」或「无法确认是否停止」，并禁止合并和保存。",
   "**只有检查后没有找到仍在运行的进程，才能显示「已停止」**（见 4.3.1）；否则显示「正在停止」或「无法确认是否停止」，并禁止合并和保存。"),
  ("确认已经退出，才能显示「已中断」；否则显示「无法确认」。", "没有找到仍在运行的进程，才能显示「已中断」（见 4.3.1）；否则显示「无法确认」。"),
  ("### 4.4 安全要求\n", f"""#### 4.3.1 「已停止」和「已中断」的限制（2026-12-01 决定）

这取代了之前的规则：「只有确认进程已经退出，才能显示『已停止』」。

- **含义**：连续两次检查都没有找到仍在运行的进程。**这不保证所有进程都已退出。** 在 macOS 上，少数离开 agent 的系统程序可能找不到；故意隐藏的程序也可能找不到。原因见 [M1 报告]({R}) 第 3 节。
- **检查不能放宽**：只要找到进程、找到不能确定属于谁的进程，或无法检查，就显示「无法确认」，不能继续、合并或保存。没有收到进程信息，不等于没有找到进程。
- **界面要说明**：不能写「已确认全部退出」或「没有遗留的进程」。停止或中断后，要在说明里写清楚：「没有找到仍在运行的进程。少数离开 agent 的系统程序可能找不到。」
- **合并和保存前要再次检查**：第一次没有找到进程后，记录相关 worktree 里的文件内容，包括未跟踪的文件。每次合并和保存前，都要再次检查进程，并和记录比较。如果找到进程、无法检查，或文件有变化，就停止操作，说明原因并请用户处理，不能直接使用改变后的内容。
- **仍然存在的风险**：再次检查能发现**检查之前**的改动，但**不能防止检查之后的改动**，也不能发现 worktree 以外的改动、网络请求，或其他已经执行的操作。
- 更严格的隔离（例如系统沙箱、容器或虚拟机）不在 v0.1 范围内。以后是否加入还没有决定。

### 4.4 安全要求
"""),
  ("列出新增的未跟踪文件，并确认没有进程还在修改 worktree。", "列出新增的未跟踪文件，并按 4.3.1 再次检查进程和文件。"),
  ("- 无法确认进程是否已经停止时，不能继续、合并或保存。\n",
   "- 找到仍在运行的进程、找到不能确定属于谁的进程，或无法检查时，不能继续、合并或保存。\n- 合并和保存前会再次检查进程和文件。如果文件有变化，就停止操作并请用户处理；这些情况都有自动化测试。\n- 界面和文档都按 4.3.1 说明「已停止」和「已中断」的限制，不会写成「已确认全部退出」。\n"),
  ("**少数 macOS 系统程序离开 agent 后无法找到，这时「已停止」可能不准确**，要由用户决定怎么处理。",
   "**少数 macOS 系统程序离开 agent 后无法找到**。用户已决定如实说明这个限制，并在合并和保存前再次检查（见 4.3.1）。"),
  ("原型总能确认进程已经停止，也总会显示", "原型检查后总是没有找到进程，文件也不会变化，并且总会显示"),
])

edit("release-plan.md", [
  (f"v0.1 是否支持 Linux（M1 的进程检查只支持 macOS）、怎样处理 [M1 报告]({R}) 第 3 节里「已停止」的缺口，以及",
   "v0.1 是否支持 Linux（M1 的进程检查只支持 macOS），以及"),
  ("并单独设计和测试怎样停止进程、确认进程已经退出。", "并单独设计和测试怎样停止进程、检查是否还有进程在运行。"),
  ("3. **先确认整个进程树已经退出，再做最终的文件快照**。如果还有后台进程，或无法确认是否已经退出，证据就不完整，MergeGate 必须拒绝。",
   "3. **先检查整个进程树，没有找到仍在运行的进程，再做最终的文件快照**。这不保证所有进程都已退出，限制见 [ui-design.md](ui-design.md) 4.3.1。如果还有后台进程，或无法检查，证据就不完整，MergeGate 必须拒绝。"),
  ("| 9 | v0.1 不支持 Windows；以后的版本再决定。M0 因此完成 | 已决定，2026-12-01 |",
   "| 9 | v0.1 不支持 Windows；以后的版本再决定。M0 因此完成 | 已决定，2026-12-01 |\n| 10 | 「已停止」和「已中断」表示没有找到仍在运行的进程，并如实说明限制；合并和保存前再次检查进程和文件。v0.1 不加入更严格的隔离。规则见 [ui-design.md](ui-design.md) 4.3.1 | 已决定，2026-12-01 |"),
])

edit("c3code-approach.md", [
  ("v0.1 要确认 agent 的进程已经退出，才能显示「已停止」，而 Windows 管理进程的方式不同",
   "v0.1 要检查 agent 是否还有进程在运行，才能显示「已停止」，而 Windows 管理进程的方式不同"),
  ("M0 的其他条件都已通过，所以 **M0 已完成**。",
   "M0 的其他条件都已通过，所以 **M0 已完成**。\n11. **如实说明「已停止」的限制（2026-12-01 决定）**：「已停止」和「已中断」只表示没有找到仍在运行的进程，不保证所有进程都已退出。合并和保存前要再次检查进程和文件，但不能防止检查之后的改动。v0.1 不加入更严格的隔离。完整规则见 [ui-design.md](ui-design.md) 4.3.1。"),
])

edit(R, [
  ("**结论：C3Code 这边的规则、权限、消息和进程管理在 macOS 上通过，但「已停止」有一个已知缺口（第 3 节）。",
   "**结论：C3Code 这边的规则、权限、消息和进程管理在 macOS 上通过。「已停止」有一个已知限制，用户已决定如实说明（第 3 节）。"),
  ("## 3. 「已停止」的已知缺口", "## 3. 「已停止」的已知限制"),
])
p = pathlib.Path(R); s = p.read_text()
a = s.index("这和已采用的规则有冲突："); b = s.index("## 4. 影响 v0.1 的发现")
s = s[:a] + """这和原来的规则有冲突：「只有确认进程已经退出，才能显示『已停止』」。

**用户已决定（2026-12-01）：如实说明这个限制。** 「已停止」和「已中断」都改为「没有找到仍在运行的进程」。合并和保存前，还要再次检查进程和文件。这能发现检查前的文件改动，但不能防止检查后的改动。完整规则见 [ui-design.md](../../../ui-design.md) 4.3.1。

- **没有放宽检查**：找到进程、无法确定进程属于谁，或无法检查时，仍然显示「无法确认」。
- **M1 没有实现合并、保存和文件检查**，所以这项新要求还没有测试，要在开发 v0.1 时完成。
- 没有选择研究更严格的隔离（系统沙箱、容器或虚拟机）。以后是否研究还没有决定。

""" + s[b:]
p.write_text(s)

edit("work/m1-collab/project/src/domain.ts", [
  ('| "unknown" // cannot confirm that every process has exited', '| "unknown" // processes were found, or could not be checked'),
  ('| "interrupted" // confirmed exit, work unfinished', '| "interrupted" // no running processes were found, work unfinished'),
  ('| "stopped" // confirmed exit after the team was stopped', '| "stopped" // no running processes were found after the team was stopped'),
  ('/** "Stopped" appears only when every agent\'s exit is confirmed. */',
   '/** "Stopped" appears only when no running processes were found for any agent. This cannot prove that all exited. */'),
])
edit("work/m1-collab/project/test/domain.test.ts", [
  ("only shows stopped once every agent's exit is confirmed", "only shows stopped once no running processes are found for any agent")])
edit("work/m1-collab/project/test/processes.test.ts", [
  ("    // This records the limit; it is not the behavior we want. If it fails, the gap may\n    // be fixed, so update the report. cleanup() stops this process.",
   "    // This is why \"stopped\" only means that no running processes were found (ui-design.md\n    // 4.3.1). If this fails, the limit may be gone, so update the docs. cleanup() stops it.")])
