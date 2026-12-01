from pathlib import Path
docs={f:Path(f).read_text(encoding="utf-8") for f in ("release-plan.md","c3code-approach.md","mechanisms-orca-vs-t3.md","ui-design.md")}
def one(f,a,b):
    assert docs[f].count(a)==1,(f,docs[f].count(a),a[:90]); docs[f]=docs[f].replace(a,b)
def line(f,start,new):
    h=[l for l in docs[f].splitlines() if l.startswith(start)]
    assert len(h)==1,(f,len(h),start); one(f,h[0],new)

R="release-plan.md"
line(R,"> **新方向（2026-11-30）**","> **v0.1 的详细范围、界面和交互**见 [ui-design.md](ui-design.md)（已采用，2026-11-30），可点击的原型见 [ui-prototype.html](ui-prototype.html)。")
one(R,"## 1. 主要决定\n","## 1. 主要决定\n\n0. **v0.1 只做核心功能，重点是多 agent 协作。** 因此，基础委派、worktree 和查看改动提前到 v0.1；按 token 和费用停止的预算仍在 v0.6。**v0.1 不能保证费用上限。**")
line(R,"| **v0.1 本地可用**","| **v0.1 核心多 agent 协作** | M1 | Web；Claude 和 Codex 担任主 agent、执行 agent 或审阅 agent；计划确认、并行工作、提问、审批、返工和停止；基础任务合同和团队消息；排队或立即发送；独立 worktree、查看改动、检查范围、合并、处理冲突和新会话审阅；保存到本地新分支；Provider 实例和凭据隔离；重启恢复；**本机安全** | **先通过协作接口验证**，再通过 [ui-design.md](ui-design.md) 6.2 的全部条件。完整流程在 Claude 主导 Codex 和 Codex 主导 Claude 两种组合中都能通过；不显示「已验证」 |")
line(R,"| **v0.2 Git 工作流**","| **v0.2 Git 工作流** | M2 | checkpoint 和回滚；每轮 diff；GitHub PR；项目命令由人批准原文；ignored 文件可共享或复制；**行内评论、基础证据记录** | 两个并行任务可以分别回滚；每条证据都能对应到具体的代码版本；代码变化后，旧证据会标为过期 |")
one(R,"| **v0.5 更多 agent 和归因** | M4-2 | 通用 ACP（**Grok Build、Cursor、OpenCode 和 DeepSeek Harness**）；","| **v0.5 更多 agent 和归因** | M4-2 | 通用 ACP（**Grok Build、Cursor、OpenCode 和 DeepSeek Harness**），这些 agent 也能参与协作；")
line(R,"| **v0.6 多 agent 协作**","| **v0.6 预算和对外协作** | M4-3 | 按 token 和费用停止；完整的 ContextBundle；对外 MCP 和 CLI；**Grok Bot 通过 MCP 接入** | 整个团队共用一个预算，执行 agent 不能超出；看不到用量的 agent 不显示精确的 token 数，也不能声称能限制它的费用；重复的外部请求不会重复创建任务；Grok Bot 通过 2.6 的安全和连接测试 |")
one(R,"v0.0 技术验证 → v0.1 会话和事件 → v0.2 代码版本和基础证据 → v0.3 远程审批\n      → v0.4 验证和合并 → v0.5 ACP 和归因 → v0.6 预算和委派 → v0.7 终端 agent",
"v0.0 技术验证 → 协作接口验证 → v0.1 核心多 agent 协作 → v0.2 回滚、PR 和基础证据\n      → v0.3 远程审批 → v0.4 验证和合并 → v0.5 ACP 和归因\n      → v0.6 预算和对外协作 → v0.7 终端 agent")
line(R,"- **v0.6 先完成预算","- **v0.1 先开放基础委派，v0.6 再加入预算**：这样可以更早交付核心价值。v0.1 限制 agent 数量、委派层数、返工次数和连续工作时间，但**这些都不是费用上限**，开始前必须提醒用户。\n- **协作接口验证是 M1 的第一步**：M0 通过后，先确认 Claude 和 Codex 能通过 C3Code 互相协作，再开发完整界面。测试内容见 [ui-design.md](ui-design.md) 6.1。真实测试会消耗订阅额度或产生费用，要单独征得同意。如果没有通过，先由用户决定怎么调整，不能直接继续开发。\n- **v0.1 的审阅不能代替 v0.4 的 verifier 和 MergeGate**：v0.1 的审阅只提供意见，结果始终标为「未验证」。")
line(R,"| 重启后恢复 |","| 重启后恢复 | ✅ 恢复状态，并有限次续跑 | ✅ daemon 让 agent 在 App 退出后继续运行；主机重启后停止 | v0.1 恢复状态，由用户确认是否继续；v0.7 支持终端 agent 持续运行 |")
line(R,"| 独立 worktree |","| 独立 worktree | ✅ | ✅ | v0.1 |")
line(R,"| 每轮 diff |","| 查看单个 agent 和合并后的改动 | ✅ 有多种 diff 来源 | ✅ | v0.1 |\n| 每轮 diff | ✅ | — 默认对比起点，也可以选择其他 commit 或分支 | v0.2 |")
line(R,"| commit 和 GitHub PR |","| commit 和 GitHub PR | ✅ | ✅ | v0.1 保存到本地新分支；v0.2 支持 PR |")
line(R,"| 委派任务给其他 agent |","| 委派任务给其他 agent | ✅ `delegate_task` | ✅ 编排 CLI | **v0.1**，单层，最多 3 个 agent（不包括主 agent） |")
line(R,"| agent 之间的持久化信箱 |","| agent 之间的持久化消息 | ◐ 子任务完成后唤醒父线程；完整信箱：？ | ✅ 消息、提问和回复 | **v0.1**，都经过 C3Code |")
line(R,"| agent 操作宿主 |","| agent 操作宿主 | ✅ MCP | ✅ CLI 和 skills | v0.1 只提供团队内部的协作工具；v0.6 支持对外 MCP 和 CLI |")
line(R,"| 6 | v0.5 支持","| 6 | v0.5 支持 Grok Build、Cursor、OpenCode 和 DeepSeek Harness；v0.6 支持 Grok Bot | 已采用，2026-11-30 |\n| 7 | v0.1 以核心多 agent 协作为重点，按 [ui-design.md](ui-design.md) 开发；基础委派提前到 v0.1，预算仍在 v0.6 | 已采用，2026-11-30 |")

A="c3code-approach.md"
one(A,"包括各版本的发布条件和依赖版本）、","包括各版本的发布条件和依赖版本）、[ui-design.md](ui-design.md)（**已采用的 v0.1 界面和协作设计**）、")
line(A,"> **新方向（2026-11-30）**","> v0.1 的详细范围和发布条件以 [ui-design.md](ui-design.md) 为准（已采用，2026-11-30）。")
line(A,"| **M1 本地闭环**","| **M1 核心多 agent 协作**（v0.1） | **第一步是协作接口验证**，通过后再开发完整界面。server + Web；Claude 和 Codex 两个适配器；Provider 实例和凭据隔离；主 agent、执行 agent 和审阅 agent；计划确认、并行工作、提问、审批、返工、停止和恢复；基础任务合同、团队消息和消息队列；独立 worktree、查看改动、检查范围、合并、处理冲突和审阅；保存到本地新分支；事件存储和 outbox；**本机安全** | 协作接口和 [ui-design.md](ui-design.md) 6.2 的全部条件都通过；未认证或来源不对的 HTTP 和 WebSocket 请求都会被拒绝；不显示「已验证」 |")
line(A,"| **M2 Git 工作流**","| **M2 Git 工作流**（v0.2） | turn diff、**行内评论**、隐藏 ref checkpoint 和回滚、GitHub PR；项目命令由人批准原文；ignored 文件可共享或复制；**基础证据记录** | 两个并行任务可以分别回滚；证据能对应到具体的代码版本，代码变化后会标为过期；不显示「已验证」 |")
line(A,"| **M4-3 多 agent 协作**","| **M4-3 预算和对外协作**（v0.6） | 按 token 和费用停止；完整的 ContextBundle；对外 MCP 和 CLI；Grok Bot 通过 MCP 接入 | 整个团队共用一个预算，执行 agent 不能超出；看不到用量时，不能声称能限制费用；重复的外部请求不会重复创建任务；Grok Bot 通过安全和连接测试 |")
line(A,"- **里程碑**（和 3.4 一致）：","- **里程碑**（和 3.4 一致）：本节是完整设计，会分阶段实现。**v0.1** 交付单层委派、基础任务合同、团队消息、新会话审阅和固定限制，具体规则以 [ui-design.md](ui-design.md) 为准；**v0.4** 交付完整证据、verifier 和 MergeGate；**v0.6** 交付按 token 和费用停止、完整的 ContextBundle，以及对外 MCP 和 CLI。任务依赖图和跨机器委派放到 v1.0 之后。")
line(A,"8. **版本计划已采用","8. **版本计划已采用（2026-11-30）**：见 [release-plan.md](release-plan.md)。M4 拆成 v0.4–v0.7；v0.1 加入本机安全；v0.2 加入行内评论和基础证据；v0.4 加入只读的 GitHub CI 状态；M0 使用 Node 26.13.1。安装依赖仍要单独确认。\n9. **v0.1 范围已采用（2026-11-30）**：以核心多 agent 协作为重点，界面参考 Claude Desktop 的简洁风格，并借鉴 Orca 和 T3 Code，见 [ui-design.md](ui-design.md)。这取代了「先完成预算，再开放委派」的安排。v0.1 有固定限制，但不能保证费用上限。M1 的第一步是协作接口验证，真实测试要单独征得同意。")

M="mechanisms-orca-vs-t3.md"
line(M,"| 事务性的事件 + outbox，重启续跑有上限","| 事务性的事件 + outbox；重启后由用户确认是否继续 | T3 + 自研 | M1（v0.1）。自动续跑到 v1.0 后再考虑 |")
line(M,"| worktree + 项目命令","| 独立 worktree、查看改动、合并和冲突处理 | T3 + Orca | M1（v0.1） |\n| 项目命令需人批准原文 + ignored 文件共享或复制 | T3 + Orca | M2（v0.2） |")
line(M,"| 编排：","| 单层委派、基础任务合同、团队消息和新会话审阅 | Orca + T3 | M1（v0.1） |\n| 团队条、待处理事项、决定记录、排队或立即发送 | Orca + T3 | M1（v0.1） |\n| 对外 MCP 和 CLI、完整的 ContextBundle | Orca + T3 + Viden | M4-3（v0.6）；任务依赖图在 v1.0 之后 |")
line(M,"| 预算硬停 |","| 按 token 和费用停止 | Viden + 自研 | M4-3（v0.6）；v0.1 只有固定限制，不能保证费用上限 |")

U="ui-design.md"
one(U,"状态：**第 2 版，已参考 Orca 和 T3 Code 改进；设计方向已确定，第 7 节的版本拆分需要确认**。","状态：**已采用（2026-11-30）**。这是第 2 版，已参考 Orca 和 T3 Code 改进。")
one(U,"第 2–6 节是 v0.1 的设计提案，还没有开发。","第 2–6 节是 v0.1 已采用的设计，还没有开发。")
one(U,"## 7. 版本调整（需要确认）","## 7. 版本调整（已采用）")
one(U,"| 版本 | 之前的安排 | 建议的新安排 |","| 版本 | 之前的安排 | 新安排 |")
one(U,"确认后，我会更新 [release-plan.md]","这些调整已经更新到 [release-plan.md]")
for f,s in docs.items(): Path(f).write_text(s,encoding="utf-8"); print("updated",f)
