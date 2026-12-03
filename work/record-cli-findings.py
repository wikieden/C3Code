"""One-time update: record the Claude and Codex findings. Do not rerun."""
import pathlib
F = "work/m1-collab/results/CLI-FINDINGS.md"
P = "work/m1-collab/REAL-TEST-PLAN.md"
def edit(name, pairs):
    p = pathlib.Path(name); s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, (name, s.count(old), old[:80])
        s = s.replace(old, new)
    p.write_text(s)

edit("release-plan.md", [
  ("v0.1 是否支持 Linux（M1 的进程检查只支持 macOS），以及",
   f"v0.1 是否支持 Linux（M1 的进程检查只支持 macOS）、**v0.1 支持哪些登录方式，以及产品是否免费、开源**（会影响能否使用 Claude 和 ChatGPT 订阅，见 [接入检查]({F}) 第 2 节），以及"),
  ("（模拟阶段已通过，真实测试还没有开始，见 [报告](work/m1-collab/results/M1-SIM-REPORT.md)）",
   f"（第一阶段的模拟测试已通过，见 [报告](work/m1-collab/results/M1-SIM-REPORT.md)。检查真实 CLI 后，还要补上 8 项功能并先做模拟测试，见 [接入检查]({F}) 第 4 节；真实测试还没有批准，见 [计划]({P})）"),
  ("| Claude Agent SDK | 0.3.321 | 0.3.330 | v0.1 以 **0.3.330** 为起点；npm 最新是 0.3.333。开始时再核对 |",
   "| Claude Agent SDK | 0.3.321 | 0.3.330 | 真实测试计划使用 **0.3.333**，它对应本机的 Claude Code 2.1.333。按 24 小时规则，最早在 2026-12-01 14:08（美国东部时间）安装，要单独批准。开发 v0.1 时再核对 |"),
  ("| Zod | 4.6.7 | 4.6.7 | v0.1 使用 **4.6.7**，只用来满足 Claude SDK 的依赖 |",
   "| Zod | 4.6.7 | 4.6.7 | v0.1 使用 **4.6.7**，只用来满足 Claude SDK 的依赖 |\n"
   "| `@anthropic-ai/sdk` | 0.93.0 | 没有核对 | 真实测试计划使用 **0.93.0**，只用来满足 Claude SDK 的依赖（要求 `>=0.93.0`）。原来的计划漏掉了它 |\n"
   "| `@modelcontextprotocol/sdk` | 1.32.2 | 没有核对 | 真实测试计划使用 **1.32.2**，只用来满足 Claude SDK 的依赖（要求 `^1.29.0`）。原来的计划漏掉了它 |"),
])
edit("ui-design.md", [
  ("\n\n先用模拟 agent 测试，再测试真实的 Claude 和 Codex。",
   f"\n>\n> **检查真实 CLI 后（2026-12-01）**：没有启动 agent。技术上可以进入真实测试，但 M1 要先补上 8 项功能，例如区分一轮成功还是失败、处理不是 C3Code 启动的一轮，以及检查 MCP 是否可用。**订阅登录不一定允许使用**，发布前要解决。见 [接入检查]({F}) 和 [等待批准的测试计划]({P})。\n\n先用模拟 agent 测试，再测试真实的 Claude 和 Codex。"),
  ("- Provider 实例和凭据隔离、本机安全、浅色和深色模式",
   f"- Provider 实例和凭据隔离（支持哪些登录方式还没有决定，见 [接入检查]({F}) 第 2 节）、本机安全、浅色和深色模式"),
])
edit("c3code-approach.md", [
  ("并且同时用着两个以上的订阅（Claude、Codex 等）。",
   f"并且同时用着两个以上的订阅（Claude、Codex 等）。**这些用户有订阅，不代表 C3Code 可以使用它们**，见 [接入检查]({F}) 第 2 节。"),
  ("| 高（M1 起即具备） |", f"| **没有确认**：订阅登录受官方规则限制，不能承诺从 M1 起支持，见 [接入检查]({F}) |"),
  ("- **Zod 只作为 SDK 的依赖**：Claude Agent SDK 的 peer dependency 要求 `zod ^4`。",
   "- **Zod 只作为 SDK 的依赖**：Claude Agent SDK 的 peer dependency 要求 `zod ^4`，还要求 `@anthropic-ai/sdk >=0.93.0` 和 `@modelcontextprotocol/sdk ^1.29.0`（2026-12-01 核对）。C3Code 自己的代码也不导入后两个包。"),
])
edit("work/m1-collab/results/M1-SIM-REPORT.md", [
  ("7. **还不知道怎样安全地把凭据交给真实的 agent。**",
   "7. **已经找到可能的安全方法，但还没有测试。** 见 [接入检查](CLI-FINDINGS.md) 第 3 节。当时的发现是："),
  ("## 8. 下一步：真实测试\n",
   "## 8. 下一步：真实测试\n\n> **已完成第 1 项（2026-12-01）**：见 [接入检查](CLI-FINDINGS.md)。后续步骤以 [真实测试计划](../REAL-TEST-PLAN.md) 为准；真实测试前，要先补上 8 项功能并完成模拟测试。下面保留原来的步骤。\n"),
])
