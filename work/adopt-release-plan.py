from pathlib import Path
import re

def load(f): return Path(f).read_text(encoding="utf-8")
def one(s, old, new, f):
    assert s.count(old) == 1, (f, s.count(old), old[:80])
    return s.replace(old, new)
def line(s, start, new, f):
    hits = [l for l in s.splitlines() if l.startswith(start)]
    assert len(hits) == 1, (f, len(hits), start)
    return s.replace(hits[0], new)

f = "release-plan.md"; r = load(f)
r = one(r, "状态：**待确认的提案**。还没有安装依赖，也没有开始写代码。", "状态：**已采用（2026-11-30）**。还没有安装依赖，也没有开始写代码。", f)
r = line(r, "> **已经确定的部分**", "> **尚未决定**：产品的新名字和标语、v0.1 最低支持的 Node 版本、是否支持 Windows，以及服务端打包工具（由 M0 确定）。", f)
a, b = r.index("## 1. 需要先看的结论"), r.index("## 2. 产品版本计划")
r = r[:a] + """## 1. 主要决定

1. **M4 拆成四个版本**（v0.4–v0.7）。原来放在 M4 的功能仍然属于 M4，只是分批发布。
2. **v0.2 加入基础证据记录**，让核心功能更早可用，但不提前做 verifier 和 MergeGate。v0.4 以前不显示「已验证」。
3. **本机安全是 v0.1 的发布条件**，不等到 M3。这个服务能执行命令，其他本机程序或恶意网页都可能尝试调用它。
4. **补上两个核心需求**：行内评论放在 v0.2，只读的 GitHub CI 状态放在 v0.4。
5. **M4 支持五个新增的 agent 或服务**：v0.5 通过 ACP 支持 Grok Build、Cursor、OpenCode 和 DeepSeek Harness；v0.6 允许 Grok Bot 通过 MCP 接入。
6. **M0 使用 Node 26.13.1 和 4.2 中的版本**，并完成 4.3 的 Effect 升级测试。

---

""" + r[b:]
r = r.replace("**新增：本机安全**", "**本机安全**").replace("**新增：行内评论、基础证据记录**", "**行内评论、基础证据记录**").replace("**新增：GitHub CI 状态（只读）**", "**GitHub CI 状态（只读）**")
r = one(r, "### 2.1 v0.1 的本机安全要求（新增）", "### 2.1 v0.1 的本机安全要求", f)
r = one(r, "### 2.2 v0.2 的基础证据（新增）", "### 2.2 v0.2 的基础证据", f)
r = one(r, "**v0.2（新增）**", "v0.2", f)
r = one(r, "**v0.4（新增）**，仅 GitHub、只读", "v0.4，仅 GitHub、只读", f)
a, b = r.index("## 5. 需要你确认"), r.index("## 资料来源")
r = r[:a] + """## 5. 决定记录

| # | 决定 | 状态 |
| --- | --- | --- |
| 1 | 把 M4 拆成 v0.4–v0.7 | 已采用，2026-11-30 |
| 2 | v0.1 必须包含本机安全 | 已采用，2026-11-30 |
| 3 | v0.2 加入行内评论和基础证据 | 已采用，2026-11-30 |
| 4 | v0.4 加入只读的 GitHub CI 状态 | 已采用，2026-11-30 |
| 5 | M0 使用 4.2 的版本（包括 Node 26.13.1），并完成 4.3 的升级测试 | 已采用，2026-11-30 |
| 6 | v0.5 支持 Grok Build、Cursor、OpenCode 和 DeepSeek Harness；v0.6 支持 Grok Bot | 已采用，2026-11-30 |

**采用这份计划不等于同意安装依赖。** 开始 M0 前要单独确认；会产生费用的真实 agent 测试，以及对外开放服务，也都要单独确认。

---

""" + r[b:]
Path(f).write_text(r, encoding="utf-8"); print("updated", f)

f = "c3code-approach.md"; s = load(f)
s = one(s, "> 日期：2026-11-27。配套文档：[t3code-research.md](t3code-research.md)（T3 Code 深度调研）。",
        "> 日期：2026-11-27，2026-11-30 更新。配套文档：[release-plan.md](release-plan.md)（**已采用的版本计划**，包括各版本的发布条件和依赖版本）、[t3code-research.md](t3code-research.md)（T3 Code 深度调研）。", f)
s = one(s, "npm 最新版是 4.1.7（2026-11-30 查询），在 M0 选定。", "npm 最新版是 4.1.7（2026-11-30 查询）。M0 先用 4.1.5，再测试 4.1.7；4.1.7 通过全部检查才用于 M1。", f)
s = one(s, "其他工具的版本在 M0 选定。", "Node 使用 26.13.1，其他工具的版本见 [release-plan.md](release-plan.md) 4.2，由 M0 验证后最终确定。", f)
s = one(s, "再加一个基础 MCP 工具。同时选定 Effect 和其他工具的版本，以及打包工具 |",
        "再加一个基础 MCP 工具。使用 [release-plan.md](release-plan.md) 4.2 的版本，测试从 Effect 4.1.5 升级到 4.1.7，并选定打包工具。用 Node 26.13.1 开发，CI 还要测试 Node 24.22.3 |", f)
s = one(s, "④ 记录选定的版本和结果。", "④ 确认项目进程使用 Node 26.13.1，`node:sqlite` 通过事务、崩溃恢复和备份测试。⑤ 记录选定的版本和结果。", f)
s = line(s, "| **M1 本地闭环** |", "| **M1 本地闭环**（v0.1） | server + Web；项目、线程、run；Claude 和 Codex 两个适配器；Provider 实例和凭据隔离；流式消息、工具卡片、审批、Stop、排队和 steer；事件存储和 outbox；**本机安全** | 用回放 provider 跑通 e2e：发消息 → 审批 → 完成 → 重启 server → 状态完整；未认证或来源不对的 HTTP 和 WebSocket 请求都会被拒绝 |", f)
s = line(s, "| **M2 Git 工作流** |", "| **M2 Git 工作流**（v0.2） | 每线程一个 worktree、turn diff、**行内评论**、隐藏 ref checkpoint 和回滚、commit 和 GitHub PR；项目命令由人批准原文；ignored 文件可共享或复制；**基础证据记录** | 两个线程并行改同一个仓库互不干扰，可以分别回滚；证据能对应到具体的代码版本，代码变化后会标为过期；不显示「已验证」 |", f)
s = line(s, "| **M3 远程** |", "| **M3 远程**（v0.3） | 配对 token（局域网、Tailscale）、scope 授权、手机适配的 Web（先做 PWA，不做原生 App） | 手机浏览器能审批正在桌面机上运行的 agent；撤销设备后，已有连接立即失效；没有对应 scope 的请求会被拒绝 |", f)
s = line(s, "| **M4 差异化** |", """| **M4-1 可信合并**（v0.4） | 完整证据、gate_strength 徽标、退出时的 diff 门、独立 verifier、MergeGate、PR 证据摘要、只读的 GitHub CI 状态 | 证据缺失或过期、verifier 拒绝或出错、代码在验证后有变化时，都不能通过 MergeGate；实现者不能验证自己的工作 |
| **M4-2 更多 agent 和归因**（v0.5） | 通用 ACP 适配器（Grok Build、Cursor、OpenCode 和 DeepSeek Harness）；AI 行归因 | 四个 agent 都通过测试，有任何一个没通过，都要先由用户决定怎么处理；没有审批请求的文件改动也能被发现 |
| **M4-3 多 agent 协作**（v0.6） | 预算硬停；单层委派、任务合同、ContextBundle 和信箱；MCP 和 CLI 双入口；Grok Bot 通过 MCP 接入 | 子 agent 的权限和预算不超过父 agent，Stop 会传给子 agent；重复请求不会重复派发；Grok Bot 通过安全和连接测试 |
| **M4-4 终端 agent**（v0.7） | 独立的 PTY daemon、终端 lane、hook 和 OSC 7501、基于 hook 的 AI 行归因 | 重启 UI 或 server 都不会中断终端里的 agent；终端 lane 始终标为 `containment` |
| **稳定版**（v1.0） | 不加新的大功能，完善可靠性、升级和文档，并通过独立的安全审查 | 见 [release-plan.md](release-plan.md) 2.3 |""", f)
s = line(s, "- **里程碑**（和 3.4 一致）：", "- **里程碑**（和 3.4 一致）：M1–M3 不做委派。v0.4 先交付证据、verifier 和 MergeGate；v0.6 再交付预算硬停和单层委派（`delegate_task` + 唤醒 + 摘要回传）。任务依赖图和跨机器委派放到 v1.0 之后。", f)
s = one(s, "这些保护没有就绪之前，不开放 ACP agent。", "这些保护没有就绪之前，不开放 ACP agent。具体是 v0.4 完成这些保护，v0.5 开放 ACP agent。\n8. **版本计划已采用（2026-11-30）**：见 [release-plan.md](release-plan.md)。M4 拆成 v0.4–v0.7；v0.1 加入本机安全；v0.2 加入行内评论和基础证据；v0.4 加入只读的 GitHub CI 状态；M0 使用 Node 26.13.1。安装依赖仍要单独确认。", f)
Path(f).write_text(s, encoding="utf-8"); print("updated", f)

f = "mechanisms-orca-vs-t3.md"; m = load(f)
head, tail = m[:m.index("## 19.")], m[m.index("## 19."):]
def row(start, new):
    global tail
    tail = line(tail, start, new, f)
row("| 审批作为一等事件", "| 审批作为一等事件并进入证据 | T3 + 自研 | M1 记录审批，M2 加入证据 |\n| 本机安全（loopback、登录、Host 和 Origin 检查） | 自研 | M1（v0.1） |")
row("| PTY daemon 独立进程", "| PTY daemon 独立进程 | Orca | M4-4（v0.7） |")
row("| turn checkpoint", "| turn checkpoint（隐藏 ref）+ AI 行归因 | T3 + Orca | checkpoint 在 M2（v0.2）；归因在 M4-2（v0.5），基于 hook 的归因在 M4-4（v0.7） |\n| 行内评论 | T3 + Orca | M2（v0.2） |")
row("| GitHub PR + 证据摘要", "| GitHub PR + 证据摘要 | 自研 | PR 在 M2（v0.2），证据摘要在 M4-1（v0.4） |\n| 只读的 GitHub CI 状态 | T3 + Orca | M4-1（v0.4） |")
row("| 通用 ACP lane", "| 通用 ACP lane（Grok Build、Cursor、OpenCode 和 DeepSeek Harness；cooperative，worktree + 退出时的 diff 门） | T3 + Viden | M4-2（v0.5） |")
row("| Grok Bot 作为外部 MCP", "| Grok Bot 作为外部 MCP 客户端（OAuth、默认只读、不能批准或合并） | T3 + 自研 | M4-3（v0.6） |")
row("| 终端 lane", "| 终端 lane（hook + OSC 7501，containment） | Orca | M4-4（v0.7） |")
row("| 编排：", "| 编排：单层委派、任务合同、信箱，MCP 和 CLI 双入口 | Orca + T3 | M4-3（v0.6）；任务依赖图在 v1.0 之后 |")
row("| 证据、verifier", "| 证据、verifier、MergeGate | Viden + 自研 | 基础证据在 M2（v0.2），其余在 M4-1（v0.4） |\n| 预算硬停 | Viden + 自研 | M4-3（v0.6） |")
row("| 休眠、自动化", "| 休眠、自动化、云 relay、原生 App | Orca / T3 / Happy | v1.0 之后 |")
Path(f).write_text(head + tail, encoding="utf-8"); print("updated", f)
