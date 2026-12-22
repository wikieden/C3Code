# 版本计划与 T3 Code、Orca 对照

> 日期：2026-11-30，2026-12-03 更新。状态：**已采用（2026-11-30）**。**M0 已完成（2026-12-01）**：本机和 GitHub CI 的检查都通过，v0.1 不支持 Windows。结果见 [M0 报告](work/m0-spike/results/M0-REPORT.md)。**M1 的协作接口验证已完成（2026-12-03）**：模拟 agent 阶段在 macOS 上通过；真实的 Claude Code 和 Codex 在两种组合下都通过了 R0–R3（连接、对话、完整协作、停止和恢复）。R4（检查稳定性的重复运行）由你决定跳过，所以**结果是否稳定没有验证**。见 [M1 报告](work/m1-collab/results/M1-SIM-REPORT.md) 第 10 节。还没有开始写 v0.1 的产品代码。
> **里程碑重新编号（2026-12-03，你的决定）**：v0.1 剩下的工作分成 M2–M8，接在 M1 后面，详见 [v0.1-plan.md](v0.1-plan.md)（已采用，2026-12-03）。原来的 M2（v0.2）、M3（v0.3）、M4（v0.4–v0.7）顺延为 **M9、M10、M11**，M4-1–M4-4 改为 M11-1–M11-4。2026-12-03 以前的记录和 `work/backups/` 里的文件仍用旧编号。
> **v0.1 加入 DeepSeek Harness（`dsh`）和 Antigravity（2026-12-03，你的决定）**：两者都通过 ACP 接入。dsh 从 v0.5 提前；Antigravity 是新增的。它们在 v0.1 需要哪些保护还没有决定，见 [v0.1-plan.md](v0.1-plan.md) 的 M4。
> **Orca 路线（2026-12-08，你的决定）**：v0.1 改为完全照 Orca 运行 agent，见 [ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md)。
> - 原来 v0.7 的终端 agent（PTY daemon、hook、OSC 7501）**并入 v0.1**，v0.1 等这条路线做完再发布（决定 B）。
> - 默认聊天视图，终端视图可选；默认完全访问；agent 用你自己的 CLI 登录。
> - 先拆分层、加固（[ARCHITECTURE-PLAN.md](ARCHITECTURE-PLAN.md) 的 A1–A5、R1–R3），再做 O1–O8。
> - Antigravity 已在 2026-12-06 退回 v0.5（[v0.1-plan.md](v0.1-plan.md) 决定 4）。
> - 下面第 1、2、3、5 节已按这些决定更新。
> 本文包括两部分：**产品版本计划**（第 2、3 节）和**依赖版本计划**（第 4 节）。
> T3 Code 为快照 `c959fac`，Orca 为快照 `c1bd89d1`。功能对照来自文档和之前的源码抽查，没有运行这两个产品。依赖版本来自两个仓库的 lockfile、配置文件和 npm。
> **v0.1 的详细范围、界面和交互**见 [ui-design.md](ui-design.md)（已采用，2026-11-30），可点击的原型见 [ui-prototype.html](ui-prototype.html)。
> **尚未决定**：产品的新名字和标语，以及 4.2.2 里还没有决定的事项。
> **已决定（2026-12-06，M8 决定 F）**：v0.1 最低支持 Node 24.22.3。
> **已决定（2026-12-08，M8）**：产品免费，Apache-2.0。登录方式：Orca 路线下 agent 用你自己的 CLI 登录；给 Anthropic 的信已经发出，**收到回复是 v0.1 的发布条件**（2026-12-21 已收到，见 [M8-QUESTIONS.md](M8-QUESTIONS.md)）。
> 已确认的方向见 [c3code-approach.md](c3code-approach.md)。产品新名字还没有定，本文暂时使用 C3Code。

---

## 1. 主要决定

1. **v0.1 只做核心功能，重点是多 agent 协作。** 因此，基础委派、worktree 和查看改动提前到 v0.1；按 token 和费用停止的预算仍在 v0.6。**v0.1 不能保证费用上限。**
2. **M11 拆成四个版本**（v0.4–v0.7）。原来放在 M11 的功能仍然属于 M11，只是分批发布。
3. **v0.2 加入基础证据记录**，让核心功能更早可用，但不提前做 verifier 和 MergeGate。v0.4 以前不显示「已验证」。
4. **本机安全是 v0.1 的发布条件**，不等到 M10。这个服务能执行命令，其他本机程序或恶意网页都可能尝试调用它。
5. **补上两个核心需求**：行内评论放在 v0.2，只读的 GitHub CI 状态放在 v0.4。
6. **M11 支持四个新增的 agent 或服务**：v0.5 通过 ACP 支持 Grok Build、Cursor 和 OpenCode；v0.6 允许 Grok Bot 通过 MCP 接入。（原来 v0.5 也包括 DeepSeek Harness，2026-12-03 提前到 v0.1，见第 8 条。）
7. **M0 使用 Node 26.13.1 和 4.2 中的版本**，并完成 4.3 的 Effect 升级测试。
8. **v0.1 加入 DeepSeek Harness 和 Antigravity**（2026-12-03）：通过通用 ACP 适配器接入，Antigravity 可能需要少量专用处理（T3 Code 给它写了专用的 ACP 适配器）。这改变了「v0.4 的保护就绪前不开放 ACP agent」的安排，v0.1 要补哪些保护见 [v0.1-plan.md](v0.1-plan.md) 的 M4。**2026-12-06 更新**：M4 结束后，dsh 只做执行 agent（加 C3Code 的插件，每条命令和写入先请求审批），Antigravity 退回 v0.5。
9. **v0.1 走 Orca 路线**（2026-12-08，[ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md)）：
   - 原来的 v0.7 终端 agent 并入 v0.1；v0.1 等这条路线做完再发布；
   - 默认聊天视图（现有的 bridge），终端视图可选，每个 agent 单独切换；
   - 默认完全访问，守护命令仍要批准（能不能挡住按 agent 照实显示）；
   - 终端里的 agent 用 `c3code` 命令 + 信箱协作，对话里的 agent 继续用 MCP 协作工具（2026-12-16）；
   - 桌面 app（Electron）进入 v0.1；
   - 第一版终端 agent 只做 Claude 和 Codex，dsh 的终端模式排在后面。

---

## 2. 产品版本计划

> **2026-12-22 更新（你的决定）**：v0.1 之后先做 v0.1.1–v0.1.5，见 **[DAILY-USE-PLAN.md](DAILY-USE-PLAN.md)**。下表的 v0.2–v0.6 是原来的顺序，已被它替换，留作记录；里面没做的内容，等 v0.1.5 以后再排。

版本号只表示先后顺序，不代表日期。每个版本达到发布条件后才发布。

| 版本 | 里程碑 | 主要内容 | 发布条件 |
| --- | --- | --- | --- |
| **v0.0**（不发布，**已完成**） | M0 | 验证 Effect RPC、SQLite、实时更新、基础 MCP 工具和工具链 | 通过方案 3.4 中 M0 的全部检查 |
| **v0.1 核心多 agent 协作**（[已发布 2026-12-21](https://github.com/wikieden/C3Code/releases/tag/v0.1.0)） | M1–M8（已完成），A1–A5、R1–R3、O1–O8 | Web 和桌面 app；Claude 和 Codex 担任主 agent、执行 agent 或审阅 agent；**DeepSeek Harness 通过 ACP 做执行 agent**；计划确认、并行工作、提问、审批、返工和停止；基础任务合同和团队消息；排队或立即发送；独立 worktree、查看改动、检查范围、合并、处理冲突和新会话审阅；保存到本地新分支；Provider 实例和凭据隔离；重启恢复；**本机安全**。**Orca 路线**：PTY daemon、终端视图、hook 和 OSC 7501 状态、`c3code` 协作命令和信箱、询问模式的审批卡片、守护命令；默认聊天视图、默认完全访问 | **先通过协作接口验证**，再通过 [ui-design.md](ui-design.md) 6.2 的全部条件。完整流程在 Claude 主导 Codex 和 Codex 主导 Claude 两种组合中都能通过；不显示「已验证」。**另加**：[ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md) 第 4 节和第 9 节的测试；[ARCHITECTURE-PLAN.md](ARCHITECTURE-PLAN.md) 第 12 节的「执行前落盘」和「结果未知」测试；收到 Anthropic 对那封信的回复 |
| **v0.2 Git 工作流** | M9 | checkpoint 和回滚；每轮 diff；GitHub PR；项目命令由人批准原文；ignored 文件可共享或复制；**行内评论、基础证据记录**；只读的阶段视图（[next-versions-plan.md](next-versions-plan.md) 3.1） | 两个并行任务可以分别回滚；每条证据都能对应到具体的代码版本；代码变化后，旧证据会标为过期；阶段只由事件推导，重启前后相同 |
| **v0.3 远程访问** | M10 | 局域网和 Tailscale 配对；按 scope 授权；手机 PWA | 手机能完成审批；设备可以撤销，撤销后已有连接立即失效；没有对应 scope 的请求会被拒绝 |
| **v0.4 可信合并** | M11-1 | 完整证据、`gate_strength`、退出时的 diff 门、独立 verifier、MergeGate、PR 证据摘要；**GitHub CI 状态（只读）** | 证据缺失或过期、verifier 拒绝或出错、代码在验证后有变化时，都不能通过 MergeGate；实现者不能验证自己的工作 |
| **v0.5 更多 agent 和归因** | M11-2 | 通用 ACP（**Grok Build、Cursor、OpenCode 和 Antigravity**；DeepSeek Harness 已提前到 v0.1），这些 agent 也能参与协作；AI 行归因（结构化 lane 用精确行范围，终端 agent 用 hook，其他情况用 checkpoint） | ACP agent 必须使用 worktree 和退出时的 diff 门；没有收到审批请求的文件改动也能被发现；精度较低的归因有明确标记；三个 agent 都通过 2.5 的测试，有任何一个没通过，都要先由你决定怎么处理 |
| **v0.6 预算和对外协作** | M11-3 | 按 token 和费用停止；完整的 ContextBundle；对外 MCP 和 CLI；**Grok Bot 通过 MCP 接入** | 整个团队共用一个预算，执行 agent 不能超出；看不到用量的 agent 不显示精确的 token 数，也不能声称能限制它的费用；重复的外部请求不会重复创建任务；Grok Bot 通过 2.6 的安全和连接测试 |
| ~~v0.7 终端 agent~~ | ~~M11-4~~ | **已并入 v0.1（2026-12-08，Orca 路线）**：PTY daemon、终端 lane、hook 和 OSC 7501 都在 O1–O4；基于 hook 的 AI 行归因移到 v0.5 | 原来的条件并入 v0.1：重启 UI、server 或桌面 app 都不会中断终端里的 agent；状态会标明来源；终端 lane 始终标为 `containment` |
| **v1.0 稳定版** | 稳定化 | 不加新的大功能，只完善可靠性、升级和文档 | 见 2.3 |

### 2.1 v0.1 的本机安全要求

v0.1 必须同时满足：

- 默认只监听 loopback，不提供对外监听的选项。
- 使用一次性启动凭据换取会话；长期凭据不出现在 URL 里。
- 所有 HTTP 和 WebSocket 请求都要认证，并检查 `Host` 和 `Origin`，防止恶意网页跨站调用或利用 DNS rebinding。没有 `Origin` 的非浏览器客户端也必须认证。
- 凭据文件只允许当前用户访问，日志不记录凭据。

这不能防御**以同一个系统用户身份运行的恶意程序**，文档要写明这一点。v0.3 的设备配对和 scope 在此基础上增加，不能取代这些检查。

### 2.2 v0.2 的基础证据

v0.2 只负责**如实记录，不判断对错**：

- 记录基准 commit、改动后的文件内容标识（要包含未提交和未跟踪的文件）和 diff。
- 记录由 C3Code 执行的检查：命令、工作目录、退出码、开始和结束时间、输出，以及检查前后的文件内容标识。如果检查期间文件有变化，就标明结果不能对应到单一的代码版本。
- 记录当时的权限模式和审批结果。
- 保存前先脱敏，并记录脱敏位置。
- agent 自己说「测试通过」只算声明，**不能当作检查证据**。
- 界面只显示「已记录」「缺失」或「过期」。**v0.4 以前不显示「已验证」。**

这样既能更早用上核心能力，也能先检验证据格式，再开发 verifier。

### 2.3 v1.0 的条件

- 数据库能从 v0.1 以后的每个正式版本升级；升级失败时可以恢复备份，并经过实际演练。
- 崩溃恢复、重复请求、未知事件和存储空间不足都有测试。
- 认证、scope、worktree 和 MergeGate 通过独立的安全审查，没有未解决的高风险问题。
- 公布正式支持的系统和 agent 版本，并在这些系统上通过安装、升级和核心流程测试。
- 性能和数据预算有明确的数值，并在 CI 中检查。数值在 v0.1 测出基线后确定。
- 正式名称、标语、商标检查和第三方版权声明都已完成。

### 2.4 为什么这样排序

```
v0.0 技术验证 → 协作接口验证 → M2–M8 → 拆分层和加固（A1–A5、R1–R3）
      → Orca 路线（O1–O8）→ v0.1 核心多 agent 协作（含终端 agent）
      → v0.2 回滚、PR 和基础证据 → v0.3 远程审批 → v0.4 验证和合并
      → v0.5 ACP 和归因 → v0.6 预算和对外协作 → v1.0
```

- **v0.4 在 v0.5 之前**：你已决定，worktree、信任标签、证据和退出时的 diff 门就绪以前，不开放 ACP agent。**2026-12-03 起有例外**：DeepSeek Harness 和 Antigravity 在 v0.1 接入，它们需要的保护要在 v0.1 里先做一部分，见 [v0.1-plan.md](v0.1-plan.md) 的 M4。
- **v0.1 先开放基础委派，v0.6 再加入预算**：这样可以更早交付核心价值。v0.1 限制 agent 数量、委派层数、返工次数和连续工作时间，但**这些都不是费用上限**，开始前必须提醒用户。
- **协作接口验证是 M1 的第一步**（**已完成，2026-12-03**：模拟测试和检查真实 CLI 后补上的 8 项功能都已通过；真实的 Claude 和 Codex 在两种组合下都通过了 R0–R3，R4 由你决定跳过，稳定性没有验证。验证中发现、要带进 v0.1 的设计见 [M1 报告](work/m1-collab/results/M1-SIM-REPORT.md) 第 10.3 节，详细记录见 [真实测试计划](work/m1-collab/REAL-TEST-PLAN.md)）：M0 通过后，先确认 Claude 和 Codex 能通过 C3Code 互相协作，再开发完整界面。测试内容见 [ui-design.md](ui-design.md) 6.1。真实测试会消耗订阅额度或产生费用，要单独征得同意。如果没有通过，先由用户决定怎么调整，不能直接继续开发。
- **v0.1 的审阅不能代替 v0.4 的 verifier 和 MergeGate**：v0.1 的审阅只提供意见，结果始终标为「未验证」。
- ~~**v0.7 放在最后**：终端 agent 最难观察和控制，PTY daemon 也是独立的大模块。~~ **2026-12-08 改**：你选了完全照 Orca，终端 agent 提前进 v0.1。难度没有变，所以先做 A1–A5 立好端口、R1–R3 加固，终端运行只是 `AgentRuntime` 端口的另一个实现。
- **v0.3 在技术上不依赖 v0.2 的 Git 功能**。如果想更早推出可信合并，可以把 v0.3 移到 v0.4 之后，代价是更晚支持手机审批。这里保留你已经确定的 M10 → M11 顺序。

---

### 2.5 v0.5：Grok Build、Cursor 和 OpenCode

> **2026-12-03 更新**：DeepSeek Harness 提前到 v0.1，和新增的 Antigravity 一起接入（[v0.1-plan.md](v0.1-plan.md) 的 M4）。下表保留它的一行作为参考；下面的 6 项测试同样适用于 v0.1 的这两个 agent。v0.5 复用 v0.1 写好的 ACP 适配器。
> **2026-12-06 更新**：Antigravity 退回 v0.5，和这三个 agent 一起做，同样要通过下面的 6 项测试；dsh 留在 v0.1，只做执行 agent。

三个 agent 共用一个 ACP 适配器，**不写专用分支**。三个都列在发布范围里，但要分别测试和标明支持情况。

| Agent | T3 Code 的接入方式 | C3Code 使用通用 ACP 的主要差距 |
| --- | --- | --- |
| Grok Build | 专用 ACP 适配器，处理 xAI 扩展 | 看不到后台任务和子 agent 的扩展状态 |
| Cursor | Cursor SDK（`@cursor/sdk`） | 实际支持的功能以 `agent acp` 返回的为准 |
| OpenCode | OpenCode 的服务 API | 缺少 ACP 没有提供的 OpenCode 专有功能 |
| DeepSeek Harness（已提前到 v0.1） | 本地 ACP 命令 | 不支持 transcript 回放和 fork |
| Antigravity（2026-12-06 退回 v0.5） | 专用 ACP 适配器 | 见 [v0.1-plan.md](v0.1-plan.md) M4 的记录 |

**每个 agent 都要通过以下测试**：

1. 创建会话、流式输出、允许和拒绝审批、取消、重启后恢复。对于 agent 没有声明的功能，界面要显示为不可用，不能猜测。
2. 没有审批请求的文件改动，仍然能被退出时的 diff 门发现。
3. **先检查整个进程树，没有找到仍在运行的进程，再做最终的文件快照**。这不保证所有进程都已退出，限制见 [ui-design.md](ui-design.md) 4.3.1。如果还有后台进程，或无法检查，证据就不完整，MergeGate 必须拒绝。脱离原进程树的进程不一定能发现，所以合并前还要再次核对文件内容。
4. 默认不使用跳过审批的参数，例如 `--always-approve` 和 `--yolo`。agent 自己的配置也可能自动批准操作，所以「没有收到审批请求」不能证明操作经过批准。
5. 对于不支持的扩展**请求**，立即返回标准的 JSON-RPC「方法不存在」错误，不能让 agent 一直等待；不支持的通知要保存原文。例如，Cursor 以前的 ACP 文档列出了需要客户端回复的 `cursor/ask_question` 和 `cursor/create_plan`（来自搜索摘要，原页面现在会跳转到 Grok Build 文档），要实际测试。
6. 使用用户已经安装并登录的 CLI，不自动下载 ACP Registry 里的程序。记录测试过的版本、实际执行的文件和 `initialize` 返回的信息。真实测试可能产生费用，运行前要先征得同意。

**Cursor 更名为 Grok Build**（截至 2026-11-30）：

- **官方已确认**：[Cursor 已更名为 Grok Build](https://grok.com/news/cursor-is-now-grok-build)，Grok Build 的终端产品已经加入 Cursor 的 agent harness，调用 `agent` 的自动化可以继续使用。从 12 月 7 日起，在 Slack、GitHub、Linear、Jira 等应用中，要用 `@Build` 代替 `@Cursor`；**这个日期不是 CLI 的停用日期**。
- **没有找到官方说明**：`cursor-agent` 和 `agent acp` 会保留多久、两个 CLI 会不会合并成一个程序，以及 `CURSOR_API_KEY`、`@cursor/sdk`、登录信息和 `~/.cursor` 会有什么变化。
- **处理方法**：暂时保留 Cursor 和 Grok Build 两个独立入口，账号和凭据也分开。v0.5 开发前和发布前各核对一次。如果确认两者已经合并，就合并入口，同时保留原有会话、配置和证据记录；**不能只根据名称判断它们是同一个程序，也不能自动共用凭据**。如果 `agent acp` 停止支持，先由你决定是否从发布范围中移除。

### 2.6 v0.6：Grok Bot 通过 MCP 接入

**连接方向**：

```
Grok Build / Cursor / OpenCode / Antigravity（以及 v0.1 的 DeepSeek Harness）：C3Code ──启动并控制──▶ agent（ACP）
Grok Bot（运行在 xAI 的云端）：                    Grok Bot ──调用──▶ C3Code（MCP）
```

T3 Code 也把 Grok Bot 当作外部 MCP 客户端。所以 C3Code 不能把它选作线程的 agent 或 verifier，也不能启动或停止它。它发起的任务由 C3Code 里的 agent 执行，并照常使用 worktree、预算、证据、verifier 和 MergeGate。

**连接条件**：根据 [Grok Bot 的 MCP 文档](https://docs.grok.com/grok-bot/mcp)，它支持 Streamable HTTP 和 OAuth 2.1 + PKCE。官方文档提到，添加私有网络里的服务器需要用户批准，但没有说明它如何访问用户的局域网。**云端的 Grok Bot 一般不能直接访问本机或普通局域网地址**，而 C3Code 的云中继要到 v1.0 以后才考虑。所以 v0.6 默认关闭这个功能；用户必须自己提供能连接到 C3Code 的 HTTPS 地址，例如反向代理或隧道。C3Code 不会自动对外开放端口。

**安全要求**：

1. 只对外开放 MCP 和 OAuth 必需的地址，不开放 Web 界面、内部 RPC 或其他接口。MCP 凭据只能用于 MCP，也不能换取其他权限。
2. 使用 OAuth + PKCE，凭据会过期，也可以撤销；撤销后立即停止新请求，并关闭已有连接。不支持长期有效的固定 token。
3. 默认只读。用户选择允许的项目后，才能授权启动任务；权限模式、预算和并行数量都有上限。
4. Grok Bot **不能**批准操作、提高权限、修改设置、读取密钥、给出 verifier 结论，也不能绕过或操作 MergeGate。
5. 官方文档说明，连接的应用会**供账号下的所有 Bot 使用**。C3Code 不能假设自己能区分是哪个 Bot 发起的请求，授权页面必须说明这一点。只读权限也会把允许项目的内容发送到 xAI 的云端，授权前也要说明。
6. 请求可以安全重试，并有频率限制和审计记录。Grok Bot 提交的内容一律视为不可信输入。
7. Grok Bot 还不支持 MCP Events 和 webhook，因此通过查询获取任务状态。仅就这一点来说，不需要 T3 为 MCP Events 打的补丁；但基础 MCP 和 OAuth 能否用未打补丁的 Effect 正常连接 Grok Bot，**还要实际测试**。

**发布前测试**：实际连接 Grok Bot；拒绝未登录、凭据过期或已撤销、项目不在允许范围内、权限不足和超出预算的请求；重复请求只创建一个任务；确认 Web 界面和内部 RPC 不能通过公开地址访问。测试需要 Grok Bot 账号，也可能产生费用，要先征得你的同意。

---

## 3. 功能对照

**图例**：✅ 有；◐ 部分支持，或方式不同；— 在查阅的资料中没有找到（**不代表一定没有**）；？ 还没有核对。C3Code 一栏是计划版本，「v1.0 后」表示还没有排期。

### 3.1 Agent 和会话

| 功能 | T3 Code | Orca | C3Code |
| --- | --- | --- | --- |
| Claude 结构化会话 | ✅ Agent SDK | ✅ | v0.1 |
| Codex 结构化会话 | ✅ app-server | ✅ | v0.1 |
| 通用 ACP | ✅ Registry 和本地命令 | ◐ 部分 agent 使用 ACP；是否支持任意 ACP 命令：？ | v0.5 |
| DeepSeek Harness | ✅ 可作为本地 ACP 命令 | ✅ 通过社区 TUI 和 hook | v0.1，ACP 执行 agent；终端模式排在 Claude、Codex 之后 |
| Antigravity | ✅ 专用 ACP 适配器 | ✅ | v0.5，通用 ACP |
| Grok Build | ✅ 专用 ACP 适配器 | ✅ | v0.5，通用 ACP |
| Cursor（已更名为 Grok Build） | ✅ Cursor SDK | ✅ | v0.5，通用 ACP；开发前重新核对 |
| OpenCode | ✅ OpenCode 服务 API | ✅ | v0.5，通用 ACP |
| Grok Bot（调用宿主，不由宿主启动） | ✅ 外部 MCP 客户端 | — | v0.6，MCP；需要用户提供 HTTPS 地址 |
| 在终端中运行 agent | — | ✅ 约 40 个 CLI | **v0.1**（Orca 路线），先做 Claude 和 Codex |
| 默认视图 | 聊天（只有聊天） | 首次引导默认 Chat，每个 agent 可选 | **v0.1** 默认聊天，终端视图可选 |
| Chat 和终端之间续接会话 | — | ✅ 复制会话后继续 | 待定：[ORCA-MODES.md](ORCA-MODES.md) 7.3 建议 v0.1 做 |
| 处理审批 | ✅ 审批卡片 | ✅ 终端、hook 或卡片，取决于 agent | v0.1 |
| 停止 | ✅ | ✅ | v0.1 |
| 排队和 steer | ✅ | ◐ 编排中可以给 worker 发消息；普通会话：？ | v0.1 |
| 重启后恢复 | ✅ 恢复状态，并有限次续跑 | ✅ daemon 让 agent 在 App 退出后继续运行；主机重启后停止 | v0.1：恢复状态；没确认完成的副作用标为「结果未知」，由用户决定；终端 agent 由 PTY daemon 持有，界面和 server 重启不中断 |
| 多账号 | ✅ Provider 实例 | ✅ 账号切换，取决于 Provider | v0.1 |
| 会话中途切换 Provider | ✅ 按预算转交历史 | ？ | v1.0 后 |

### 3.2 Git 和审阅

| 功能 | T3 Code | Orca | C3Code |
| --- | --- | --- | --- |
| 独立 worktree | ✅ | ✅ | v0.1 |
| 查看单个 agent 和合并后的改动 | ✅ 有多种 diff 来源 | ✅ | v0.1 |
| 每轮 diff | ✅ | — 默认对比起点，也可以选择其他 commit 或分支 | v0.2 |
| 工作区快照和回滚 | ✅ | — 文档里的 checkpoint 是状态备注 | v0.2 |
| 行内评论发给 agent | ✅ | ✅ | v0.2 |
| commit 和 GitHub PR | ✅ | ✅ | v0.1 保存到本地新分支；v0.2 支持 PR |
| 查看 CI 状态 | ✅ | ✅ | v0.4，仅 GitHub、只读 |
| CI 变化时唤醒 agent | ✅ | ？ | v1.0 后 |
| GitHub 以外的平台 | ✅ 多个平台 | ✅ 多个平台 | v1.0 后 |

### 3.3 验证和控制

| 功能 | T3 Code | Orca | C3Code |
| --- | --- | --- | --- |
| 统一的 `gate_strength` 标签 | — | — | **v0.4** |
| 与代码版本对应的检查证据 | — | ◐ worker 会汇报证据，但没有找到统一的证据记录 | **v0.2 基础版，v0.4 完整版** |
| 强制使用独立 verifier | — | ◐ 可以让另一个 agent 审阅；没有找到强制验证 | **v0.4** |
| 根据验证结果拦截合并 | — | ◐ 决策门用于等待人的决定；没有找到根据验证结果拦截合并的功能 | **v0.4** |
| AI 行归因 | — | ✅ 只存在本地，可以导出 | v0.5（包括终端 agent 的 hook 归因） |
| 用量显示和提醒 | ✅ | ✅ 超过 80% 时提醒 | v0.6，随预算提供 |
| C3Code 式的任务预算硬停 | — | — | **v0.6** |

**这一节才是 C3Code 的差异点。** AI 行归因 Orca 已经有了，单独做不算独特。C3Code 的不同之处，是把归因、证据、verifier 和 MergeGate 连在一起。

### 3.4 协作、远程和平台

| 功能 | T3 Code | Orca | C3Code |
| --- | --- | --- | --- |
| 委派任务给其他 agent | ✅ `delegate_task` | ✅ 编排 CLI | **v0.1**，单层，最多 3 个 agent（不包括主 agent） |
| agent 之间的持久化消息 | ◐ 子任务完成后唤醒父线程；完整信箱：？ | ✅ 消息、提问和回复 | **v0.1**，都经过 C3Code |
| 有依赖关系的任务 | ◐ 可以用 Workflows（Labs）编排 | ✅ | v1.0 后 |
| agent 操作宿主 | ✅ MCP | ✅ CLI 和 skills | v0.1：`c3code` 命令 + skill（Orca 路线 O5，给终端里的 agent；对话里的继续用 MCP）；v0.6 支持对外 MCP |
| 局域网和 Tailscale | ✅ | ✅ 远程 server 为 beta | v0.3 |
| 按 scope 授权 | ✅ 每个 RPC 都检查 | ◐ 已配对的手机可以读文件、操作终端和 agent，官方说明这不是按仓库隔离的只读沙箱 | v0.3 |
| 手机访问 | ✅ 原生 App | ✅ 原生 App（beta） | v0.3，PWA |
| 云中继 | ✅ T3 Connect（隧道；relay 不在数据路径上） | ✅ Orca Relay | v1.0 后 |
| SSH | ✅ 桌面端管理 | ✅ | v1.0 后 |
| 桌面 App | ✅ | ✅ | **v0.1**，Electron（O7） |
| 集成终端 | ✅ | ✅ | v0.1 有 agent 的终端视图（可以直接输入）；给人用的独立 shell 终端：待定 |
| 内置浏览器、设备或模拟器 | ✅ | ✅ | v1.0 后 |
| 自动化 | ✅ 定时任务、Workflows（Labs） | ✅ automations、bots | v1.0 后 |

**主动接受的差距**：v1.0 以前不追赶原生手机 App、云中继、浏览器和设备工具、自动化，也不支持 GitHub 以外的平台。v0.1–v0.3 的功能会明显少于 T3 和 Orca，所以 v0.2 的基础证据很重要。

---

## 4. 依赖版本计划

### 4.1 选择原则

1. **优先选 T3 或 Orca 实际安装过的版本**，并考虑它和其他工具是否兼容。两者都没有合适的版本时，再根据官方支持列表选择。
   **选用前也要检查已知漏洞**，因为 T3 或 Orca 使用的版本可能已经不安全。例如，两者都使用的 `cross-spawn` 7.0.6 有严重漏洞（只影响 Windows，2026-12-01 发现）。
2. **固定确切版本**，不使用 `^` 或 `~`，并提交 lockfile。
3. **不安装发布不到 24 小时的版本**，降低恶意发布或问题版本带来的风险。安装时要检查所有依赖，包括间接依赖。
4. **依赖的安装脚本默认关闭**。确实需要时，说明用途并征得你的同意。
5. 下面的版本**已经在这台 Mac 上一起安装并测试**（2026-12-01），没有版本冲突。之后如果发现冲突，就更新本表并写明原因，不能忽略 peer dependency 警告。

### 4.2 M0 使用的版本

T3 和 Orca 两栏中，npm 包的版本来自 lockfile；Node 和 pnpm 的版本来自 `package.json`。「npm 最新」查询于 2026-11-30。

| 依赖 | T3 Code | Orca | npm 最新 | **C3Code M0** | 说明 |
| --- | --- | --- | --- | --- | --- |
| Node.js | 26.13.1 | 24 | 不适用 | **26.13.1** | 和 T3 相同，也是目前最新的 Node 26 安全版本。26.14.0 在查询当天才发布，而且不是安全版本，所以先不用。原因和兼容计划见 4.2.1 |
| pnpm | 12.14.0 | 12.18.0 | 12.25.1 | **12.16.1** | 使用本机已有版本，介于两者之间 |
| `effect` | 4.1.5，有补丁 | 不使用 | 4.1.7 | **4.1.5 → 4.1.7，无补丁** | 两个版本都通过了本机检查，按 4.3 **选用 4.1.7** |
| `@effect/platform-node` | 4.1.5 | 不使用 | 4.1.7 | **4.1.5 → 4.1.7** | 必须和 `effect` 同版本。T3 给它的依赖 `@effect/platform-node-shared` 打了补丁，我们不用 |
| `@effect/vitest` | 4.1.5，有补丁 | 不使用 | 4.1.7 | **4.1.5 → 4.1.7，无补丁** | 要求 Vitest `>=5 <6`。T3 的补丁用于适配 Vite+；M0 已确认我们不需要 |
| `@effect/atom-react` | 4.1.5 | 不使用 | 4.1.7 | **4.1.5 → 4.1.7** | 必须和 `effect` 同版本 |
| TypeScript | 使用 `tsrs` beta | 7.0.2 | 7.0.2 | **7.0.2** | 和 Orca 相同。T3 的 `apps/marketing` 例外，仍用 TypeScript |
| `@effect/tsgo` | 0.67.1 | 不使用 | 0.74.1 | **0.74.1** | 已确认；支持 TypeScript 7.0.2 和 Oxlint 1.95.0 |
| Oxlint | 1.94.0（Vite+） | 1.94.0 | 1.96.0 | **1.95.0** | 已确认；1.96.0 不在 `effect-tsgo` 0.74.1 的支持列表里 |
| `oxlint-tsgolint` | 没有单独安装 | 7.0.2007 | 7.0.2009 | **7.0.2009（按需）** | 7.0.2007 不在支持列表里，所以不选 Orca 的版本。M0 没有安装，也没有运行需要类型信息的规则 |
| Oxfmt | 0.79.0（Vite+） | 0.79.0 | 0.81.0 | **0.79.0** | 两者相同。0.81.0 在查询当天才发布 |
| Vite | Vite+ 内置，包版本 8.3.8001 | 8.3.6 | 8.4.0 | **8.3.6** | 和 Orca 相同。T3 用的是 Vite+ 的替代包，版本号不能和 Vite 直接比较 |
| Vitest | 5.1.1（Vite+） | 5.1.0 | 5.1.2 | **5.1.1** | 和 Vite+ 1.8.0 内置的版本相同，也符合 `@effect/vitest` 的要求 |
| `@vitejs/plugin-react` | 6.1.2 | 6.1.2 | 6.3.0 | **6.1.2** | 两者相同 |
| React / React DOM | 19.3.0 | 19.2.9（React） | 19.3.1 | **19.3.0** | 和 T3 相同，两个包必须同版本。Orca 的 React DOM 声明为 `~19.2.9`，没有核对实际安装版本 |
| `@types/node` | 24.12.4 | 声明为 `^24.19.2` | 26.6.11 | **24.12.4** | 和 T3 相同。虽然用 Node 26 开发，但继续使用 Node 24 的类型，减少误用 Node 26 新 API 的可能；CI 还要在 Node 24 上实际运行 |
| 服务端打包工具 | Vite+ | 没有核对 | `tsdown` 0.23.7 | **`tsdown` 0.23.7** | 构建后的 server 能在 Node 26.13.1 和 24.22.3 上运行。M0 没有验证怎样发布给用户 |
| `redis` | 6.2.1 | 没有核对 | 6.4.0 | **6.2.1** | M0 新增：`@effect/platform-node` 要求的 peer dependency，M0 的代码没有直接使用。固定到 T3 的版本 |
| `scheduler` | 0.28.0 | 没有核对 | 0.28.0 | **0.28.0** | M0 新增：`@effect/atom-react` 要求的 peer dependency |
| `@types/react` / `@types/react-dom` | 19.3.0 | 没有核对 | 19.3.3 / 19.3.0 | **19.3.0** | M0 新增：Web 类型检查需要，已单独同意（包括间接依赖 `csstype` 3.2.4） |

#### 4.2.1 为什么使用 Node 26

| | Node 24 | Node 26 |
| --- | --- | --- |
| 当前阶段 | 维护期（2026-10-20 起） | Active LTS（2026-10-28 起，2027-10-20 进入维护期） |
| 停止支持 | 2028-04-30 | **2029-04-30** |
| 当前最新的安全版本 | 24.22.3（2026-11-10） | **26.13.1（2026-11-10）** |
| `node:sqlite` | 候选发布（稳定性 1.2） | 候选发布（稳定性 1.2） |

- **不再使用本机的 24.16.0**：它至少缺少 24.18.1、24.22.1 和 24.22.3 这三个安全版本。之前只因为本机已安装就选它，理由不充分。
- **兼容性**：查到的核心包声明都允许使用 Node 26。`effect` 和 `@effect/tsgo` 没有声明 Node 版本要求，需要实际测试。
- **SQLite 的风险没有变化**：在查过的 24.16.0、26.13.1 和 26.14.0 中，`node:sqlite` 都还是候选发布状态，文档里都有备份 API。M0 的事务、进程崩溃恢复和备份测试已在本机通过；没有测试断电，备份期间也不能写入（见 4.2.2）。
- **本机测试以 Node 26 为主（2026-12-01 起）**：日常测试、反向检查和重复测试只用 Node 26。每个阶段完成时，再用 Node 24 完整运行一次，不重复。CI 不占用本机时间，仍然测试两个版本。
- **开发版本和用户需要的版本是两回事**：T3 用 26.13.1 开发，但发布的 server 支持 `^22.16 || ^23.11 || >=24.10`。C3Code 用 Node 26 开发，M0 的 CI 测试 **26.13.1 和 24.22.3**，以后随安全版本更新。**v0.1 最低支持 Node 24.22.3**（2026-12-06，[M8-PLAN.md](M8-PLAN.md) 决定 F），发布前在两个版本上各完整检查一次。
- **不影响本机其他项目**：在项目的 `devEngines.runtime` 中固定 `26.13.1`，并设置 `onFail: "download"`，由 pnpm 为项目下载 Node。不修改 nvm 的默认版本，也不全局安装。
- **M0 要确认实际使用的版本**：通过 pnpm 运行的开发、测试、构建和 server 进程，都要检查 `process.version` 是 `v26.13.1`。直接运行 `node` 仍可能使用本机的 24.16.0，所以统一通过 pnpm 脚本运行。
- **终端功能以后单独验证**：T3 在 Node 26 下使用 `node-pty` 1.2.0-beta.15。计划用于 v0.1（O1，原来是 v0.7）的稳定版 1.1.0 还没有在 Node 26 上验证，但不影响 M0。

#### 4.2.2 M0 的结果（2026-12-01）

- **GitHub CI**：Ubuntu 24.04 上的 Node 26.13.1 和 24.22.3 都通过，使用 Effect 4.1.7，见 [首次 CI 结果](https://github.com/wikieden/C3Code/actions/runs/46595727306)。
- **本机检查**：Node 26.13.1 和 24.22.3 分别搭配 Effect 4.1.5 和 4.1.7，四个组合都通过了全部检查，每个组合有 22 个测试。构建后的版本也在浏览器里测过，包括 server 重启。
- **Windows**：v0.1 不支持（2026-12-01 决定），所以 M0 不需要在 Windows 上通过。以后的版本是否支持还没有决定；如果要支持，要先在 Windows 上重新运行 M0 的检查，并单独设计和测试怎样停止进程、检查是否还有进程在运行。
- **v0.1 要处理的问题**：重新连接后，客户端要从最后的序号重新订阅，并刷新只加载一次的数据；每个 RPC 命令和 MCP 工具都要设置严格解码，并有测试检查。
- **还没有决定**：
  1. 是否安装官方的 `@effect/sql-sqlite-node`（建议安装）。M0 测试的是复制来的 4.1.5 源码，安装后要重新测试。
  2. 怎样备份：M0 的客户端在备份期间不能写入。
  3. 批准和合并等关键记录是否使用 `synchronous = FULL`。M0 没有测试断电。

完整结果和没有测试的内容见 [M0 报告](work/m0-spike/results/M0-REPORT.md)。

### 4.3 M0 的 Effect 升级测试

> **结果（2026-12-01）：选用 4.1.7。** 它在本机的两个 Node 版本上都通过了全部检查。解码规则 1、3 和 5 已重新测试；规则 2 要等有 agent 消息时才能测试，规则 4 在 M0 中没有用到。

1. 先用 **4.1.5** 跑通 M0，作为基线。
2. 再把 `effect` 和所有 `@effect/*` 包**一起**升级到 **4.1.7**，重跑全部检查。`@effect/vitest` 4.1.7 要求 `effect ^4.1.7`，所以不能只升级其中一个。
3. 重新确认 3.2 节的解码规则，包括未知字段、嵌套字段和未知事件。
4. 4.1.7 全部通过，就用于 M1；否则继续使用 4.1.5，并记录原因。

`@effect/tsgo` 有自己的版本号，不参与这一步，但升级后要重新运行类型检查和 lint。

### 4.4 以后才安装的依赖

| 依赖 | T3 Code | Orca | 计划 |
| --- | --- | --- | --- |
| Claude Agent SDK | 0.3.321 | 0.3.330 | 真实测试计划使用 **0.3.333**，它对应本机的 Claude Code 2.1.333。**已安装到 M1 测试项目（2026-12-01）**，还没有运行过，见 [真实测试计划](work/m1-collab/REAL-TEST-PLAN.md) 2.1.1。它不是开源许可证，**发布前要确认能否一起分发**。开发 v0.1 时再核对 |
| Zod | 4.6.7 | 4.6.7 | v0.1 使用 **4.6.7**，只用来满足 Claude SDK 的依赖。已安装到 M1 测试项目 |
| `@anthropic-ai/sdk` | 0.93.0 | 没有核对 | 真实测试计划使用 **0.93.0**，只用来满足 Claude SDK 的依赖（要求 `>=0.93.0`）。原来的计划漏掉了它。已安装到 M1 测试项目 |
| `@modelcontextprotocol/sdk` | 1.32.2 | 没有核对 | 真实测试计划使用 **1.32.2**，只用来满足 Claude SDK 的依赖（要求 `^1.29.0`）。原来的计划漏掉了它。已安装到 M1 测试项目 |
| TanStack Router | 1.170.10 | 没有直接使用 | v0.1 以 **1.170.10** 为起点；M0 不需要路由 |
| Tailwind CSS | 4.3.3 | 4.3.5 | v0.1 以 **4.3.5** 为起点；`@tailwindcss/vite` 要使用同一版本 |
| ACP 客户端 | 自己的 `effect-acp` | 没有核对 | **已定（2026-12-03）**：v0.1 使用官方的 `@agentclientprotocol/sdk` **2.12.0**（Apache-2.0），安装前要你单独同意。见 [v0.1-plan.md](v0.1-plan.md) 的决定 5 和 5.1 |
| `node-pty` | 1.2.0-beta.15 | 1.1.0 | **v0.1（O1）已用 1.1.0**（2026-12-09，你同意安装）：安装脚本审查过、不运行，用包里的预编译文件（N-API）；在 Node 26 和 24 上测试通过。macOS 的 `spawn-helper` 缺执行权限，ptyd 启动时补上（`apps/ptyd/AGENTS.md`） |
| `@xterm/xterm`、`@xterm/addon-fit` | 没有核对 | 没有核对 | **v0.1（O2）用 6.0.0 和 0.11.0**（2026-12-09，你同意安装）：没有安装脚本，没有其他依赖。构建时改写 4 处样式调用，让它符合页面的安全规则（`apps/web/AGENTS.md`） |
| Electron | 声明为 44.10.1 | 声明为 45.4.1 | **45.6.1，已安装（2026-12-08，你同意）**，用于 `apps/desktop`；安装脚本仍默认跳过，由 `apps/desktop` 自己的脚本下载 |

Claude Code、Codex、Grok Build、Cursor、OpenCode 和 DeepSeek Harness 的 CLI 都由用户安装，不固定为 npm 依赖。Grok Bot 是云端服务，不需要安装 CLI。每个版本都要公布**测试过的 CLI 版本**，并在启动时检查它们支持的功能。

### 4.5 升级规则

- **Node 单独升级**：尽快安装所用 LTS 版本的安全更新；升级主版本前，重新测试 SQLite、子进程和原生模块。
- **Effect 一组**：`effect` 和所有 `@effect/*` 包（`@effect/tsgo` 除外）一起升级，并重新测试解码规则。
- **类型检查和 lint 一组**：TypeScript、`@effect/tsgo`、Oxlint 和 `oxlint-tsgolint` 一起升级，先核对官方支持列表。
- **Web 一组**：Vite、Vitest 和 React 插件一起检查兼容性；React 和 React DOM 使用同一版本。
- **Agent SDK 单独升级**：先通过录制的回放测试，再测试真实的 agent。真实测试可能产生费用，运行前要先征得同意。
- 普通升级一次只改一组，方便定位问题。**安全更新可以提前处理**，也可以例外缩短 24 小时的等待期，但要记录原因，并照常通过测试。

---

## 5. 决定记录

| # | 决定 | 状态 |
| --- | --- | --- |
| 1 | 把 M11 拆成 v0.4–v0.7 | 已采用，2026-11-30；v0.7 于 2026-12-08 并入 v0.1（第 20 条） |
| 2 | v0.1 必须包含本机安全 | 已采用，2026-11-30 |
| 3 | v0.2 加入行内评论和基础证据 | 已采用，2026-11-30 |
| 4 | v0.4 加入只读的 GitHub CI 状态 | 已采用，2026-11-30 |
| 5 | M0 使用 4.2 的版本（包括 Node 26.13.1），并完成 4.3 的升级测试 | 已采用，2026-11-30 |
| 6 | v0.5 支持 Grok Build、Cursor、OpenCode 和 DeepSeek Harness；v0.6 支持 Grok Bot | 已采用，2026-11-30；DeepSeek Harness 于 2026-12-03 提前到 v0.1（第 12 条） |
| 7 | v0.1 以核心多 agent 协作为重点，按 [ui-design.md](ui-design.md) 开发；基础委派提前到 v0.1，预算仍在 v0.6 | 已采用，2026-11-30 |
| 8 | 按 4.3 的规则选用 Effect 4.1.7，服务端打包使用 `tsdown` 0.23.7 | 根据 M0 的本机结果确定，2026-12-01 |
| 9 | v0.1 不支持 Windows；以后的版本再决定。M0 因此完成 | 已决定，2026-12-01 |
| 10 | 「已停止」和「已中断」表示没有找到仍在运行的进程，并如实说明限制；合并和保存前再次检查进程和文件。v0.1 不加入更严格的隔离。规则见 [ui-design.md](ui-design.md) 4.3.1 | 已决定，2026-12-01 |
| 11 | 里程碑重新编号：v0.1 剩下的工作为 M2–M8；原来的 M2、M3、M4 顺延为 M9、M10、M11 | 已决定，2026-12-03 |
| 12 | v0.1 加入 DeepSeek Harness 和 Antigravity（ACP）；它们在 v0.1 需要的保护待定，见 [v0.1-plan.md](v0.1-plan.md) | 已决定加入，2026-12-03；2026-12-06 M4 结束：dsh 只做执行 agent，Antigravity 退回 v0.5（第 19 条） |
| 13 | 采用 [v0.1-plan.md](v0.1-plan.md) 的 M2–M8 | 已采用，2026-12-03 |
| 14 | 和 Orca、T3 Code 一样，把登录 shell 的全部环境变量传给 agent，不按名字过滤；按 agent 可以加变量或设为空 | 已决定，2026-12-03 |
| 15 | 真实测试：M3 每个组合 1 次，M8 每个组合 2 次（比建议少） | 已决定，2026-12-03 |
| 16 | 产品代码放在仓库根目录，用 M0 的结构；`work/` 只放原型和测试记录 | 已决定，2026-12-03 |
| 17 | ACP 客户端用官方的 `@agentclientprotocol/sdk` | 已决定，2026-12-03 |
| 18 | v0.1 只支持 macOS，Linux 放到 v0.2 或以后 | 已决定，2026-12-03 |
| 19 | Antigravity 退回 v0.5；dsh 在 v0.1 只做执行 agent | 已决定，2026-12-06（[v0.1-plan.md](v0.1-plan.md) 决定 4） |
| 20 | v0.1 完全照 Orca：终端 agent 从 v0.7 并入 v0.1，v0.1 等这条路线做完再发布；默认完全访问；协作改用 `c3code` 命令；桌面 app 进入 v0.1 | 已决定，2026-12-08（[ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md) 第 8 节） |
| 21 | O1 之前先做 A1–A5 和 R1–R3；R2、R3 加「执行前落盘」和「结果未知」 | 已决定，2026-12-08（[ARCHITECTURE-PLAN.md](ARCHITECTURE-PLAN.md) 第 9、12 节） |
| 22 | 默认聊天视图，终端视图可选 | 已决定，2026-12-08（[ORCA-MODES.md](ORCA-MODES.md) 第 6 节） |
| 23 | 产品免费，Apache-2.0；agent 用你自己的 CLI 登录；收到 Anthropic 的回复是 v0.1 的发布条件 | 已决定，2026-12-08（M8） |
| 24 | v0.1 之后先做「日常可用」的 v0.1.1–v0.1.5，替换原来 v0.2–v0.6 的顺序；新任务默认由一个 agent 直接做，默认自动审批 | 已决定，2026-12-22（[DAILY-USE-PLAN.md](DAILY-USE-PLAN.md) 第 9 节） |

**采用这份计划不等于同意安装依赖。** M0 的下载已经同意（2026-11-30）；以后新增依赖、会产生费用的真实 agent 测试，以及对外开放服务，也都要单独确认。

---

## 资料来源

- T3 Code：`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`patches/`、`docs/user/`、`docs/internals/`
- Orca：`package.json`、`pnpm-lock.yaml`、`docs/site/content/docs/`
- [Effect tsgo 支持的版本](https://github.com/Effect-TS/tsgo)、[Node.js 发布列表](https://nodejs.org/dist/index.json)、npm registry（2026-11-30 查询）
- 之前的调研：[t3code-research.md](t3code-research.md)、[mechanisms-orca-vs-t3.md](mechanisms-orca-vs-t3.md)、[deepseek-harness-comparison.md](deepseek-harness-comparison.md)
