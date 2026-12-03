"""One-time update: record the M1 simulated-agent results. Do not rerun."""
import pathlib
R = "work/m1-collab/results/M1-SIM-REPORT.md"
def edit(name, pairs):
    p = pathlib.Path(name); s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, (name, s.count(old), old[:70])
        s = s.replace(old, new)
    p.write_text(s)
edit("ui-design.md", [
  ("先用模拟 agent 测试，再测试真实的 Claude 和 Codex。",
   f"> **进展（2026-12-01）**：模拟 agent 阶段已在 macOS 上通过，但还没有测试真实的 Claude 和 Codex，所以**这项验证还没有通过**。第 3、4 项通过了 C3Code 这边的模拟测试；第 1、2 项还要用真实 agent 测试；第 5 项还没有开始。测试还发现，**少数 macOS 系统程序离开 agent 后无法找到，这时「已停止」可能不准确**，要由用户决定怎么处理。见 [模拟测试报告]({R})。\n\n先用模拟 agent 测试，再测试真实的 Claude 和 Codex。"),
])
edit("release-plan.md", [
  ("还没有开始写产品代码，M1 也没有开始。", f"**M1 已经开始**：协作接口验证的模拟 agent 阶段已在 macOS 上通过，真实的 Claude 和 Codex 还没有测试，见 [模拟测试报告]({R})。还没有开始写产品代码。"),
  ("- **协作接口验证是 M1 的第一步**：", f"- **协作接口验证是 M1 的第一步**（模拟阶段已通过，真实测试还没有开始，见 [报告]({R})）："),
  ("以及 4.2.2 里还没有决定的事项。", f"v0.1 是否支持 Linux（M1 的进程检查只支持 macOS）、怎样处理 [M1 报告]({R}) 第 3 节里「已停止」的缺口，以及 4.2.2 里还没有决定的事项。"),
])
edit("c3code-approach.md", [
  ("**M0 已完成（2026-12-01）；v0.1 不支持 Windows**", f"**M0 已完成（2026-12-01）；v0.1 不支持 Windows；M1 的模拟 agent 测试已在 macOS 上通过（[报告]({R})），真实 agent 还没有测试**"),
])
edit("work/m0-spike/results/M0-REPORT.md", [("M1 还没有开始。", "M1 的进展见 [M1 模拟测试报告](../../m1-collab/results/M1-SIM-REPORT.md)。")])
