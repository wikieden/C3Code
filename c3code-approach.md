# C3Code 方案：参考 T3 Code、Viden 经验与同类开源项目

> 日期：2026-11-27，2026-12-03 更新。**M0 已完成（2026-12-01）；v0.1 不支持 Windows；M1 的协作接口验证已完成（2026-12-03）**：模拟 agent 测试和真实的 Claude Code、Codex 的 R0–R3 都已在 macOS 上通过，R4 跳过，稳定性没有验证（[报告](work/m1-collab/results/M1-SIM-REPORT.md) 第 10 节）。M0 见 [M0 报告](work/m0-spike/results/M0-REPORT.md)；M1 之后的规划见 [next-versions-plan.md](next-versions-plan.md) 和 [v0.1-plan.md](v0.1-plan.md)（已采用，2026-12-03）。配套文档：[release-plan.md](release-plan.md)（**已采用的版本计划**，包括各版本的发布条件和依赖版本）、[ui-design.md](ui-design.md)（**已采用的 v0.1 界面和协作设计**）、[t3code-research.md](t3code-research.md)（T3 Code 深度调研）。
> 输入：① T3 Code 源码与文档；② 你自己的 Viden 仓库（`~/Documents/GitHub/viden`，读了 README、CLAUDE.md、PLAN.md、架构评审、harness 方向、GUI 选型、Codex adapter 记录）；③ 20 个同类开源项目的 GitHub 实时数据和 README（原始数据：`work/landscape/repos-2026-11-27.jsonl`）。
> 标注约定：**[事实]** 来自仓库或 API；**[判断]** 是我的推断或建议，需要你拍板。

---

## 0. 结论先行

1. **[判断] C3Code 不要再做 harness，只做控制平面。** Viden 用 7 个月同时做了「自研 agent（provider、工具、LSP）」和「监督外部 agent（lane）」两件事。这两件事各自都是一个完整产品，范围翻了一倍。T3 Code、Orca、Happy 这些高星项目全都只做后一件。
2. **[判断] 先做 server + Web 客户端，并从第一天起支持远程。** 同类项目里，增长最快的几个（T3 Code 8.1 万星，Orca 14 万星，Happy 2.5 万星）卖点都是「换台设备或用手机也能接着管 agent」。Viden 是本地终端 TUI 优先，这正是它和头部项目差距最大的地方。
3. **[判断] 差异化放在 Viden 已经想清楚、而 T3 Code 没做的地方**：门控强度可视、Evidence/MergeGate/verifier（做完的活算不算数）、AI 行归因（哪些行是 agent 写的）、预算硬停，以及（如果目标用户在国内）国产模型和 CLI 接入、不依赖 Cloudflare/Clerk 的远程方案。
4. **主要方向已定**（第 5 节）：做新产品，不复用 Viden 的 Rust Core；技术栈参考 T3，使用全栈 TS 和 Effect，但不 fork T3 Code。产品的新名字和标语还没有定。

---

## 1. 同类开源项目全景

星数取自 GitHub API，时间 2026-11-27。

| 项目 | ★ | 许可 | 形态 | 一句话 |
| --- | ---: | --- | --- | --- |
| [anomalyco/opencode](https://github.com/anomalyco/opencode)（原 sst/opencode） | 229k | MIT | Agent 本体（client/server） | 是 harness，不是控制平面，对 C3Code 来说是**要接入的 provider** |
| [stablyai/orca](https://github.com/stablyai/orca) | 140k | MIT | Electron「agent IDE」+ 手机 + 云 | Chat 和终端两种界面可以互转；coordinator 拆任务分给 worker；Slack/Linear/GitHub 里的 bot；远程 server、SSH、云 VM |
| [zed-industries/zed](https://github.com/zed-industries/zed) | 96k | GPL/混合 | 编辑器 + ACP 宿主 | ACP 的发源地；线程侧栏、per-edit checkpoint、terminal thread |
| [OpenHands/OpenHands](https://github.com/OpenHands/OpenHands) | 94k | MIT | Python agent SDK + Agent Server | 类型化事件流；风险分级确认；Local 和 Remote 会话 API 相同 |
| [pingdotgg/t3code](https://github.com/pingdotgg/t3code) | 81k | MIT | Node server + Web/Electron/RN | 见配套文档；架构最完整的参考 |
| [BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban) | 29k | Apache-2.0 | Rust（Axum）+ React，`npx` 分发 | 看板式「任务 → attempt → worktree」；`executors` crate 封装各 agent；已加上 relay、tunnel、WebRTC 和 Tauri 桌面端 |
| [slopus/happy](https://github.com/slopus/happy) | 25k | MIT | CLI 包装 + 端到端加密同步服务 + RN | 用 `happy` 代替 `claude` 启动；服务端只存密文；移动端优先 |
| [winfunc/opcode](https://github.com/winfunc/opcode)（原 Claudia） | 22k | **AGPL-3.0** | Tauri + React | 只服务 Claude Code：会话管理、自定义 agent |
| [ParadevAI/Paradev](https://github.com/ParadevAI/Paradev)（原 Superset） | 17k | MIT | 桌面 + Web + 手机 + 云 worker | 对标 Codex App 和 Conductor；有 relay、realtime、agent-worker |
| [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui)（CloudCLI） | 15k | **AGPL-3.0** | Node server + React（Web/手机） | 给多个 CLI 套一层 Web UI |
| [smtg-ai/claude-squad](https://github.com/smtg-ai/claude-squad) | 9k | **AGPL-3.0** | Go TUI | tmux + worktree，最轻量的并行方案 |
| [generalaction/emdash](https://github.com/generalaction/emdash) | 6k | Apache-2.0 | 桌面 + workspace-server | 并行 agent |
| [agentclientprotocol/agent-client-protocol](https://github.com/agentclientprotocol/agent-client-protocol) | 4.8k | Apache-2.0 | 协议 | 编辑器和 agent 之间的标准协议（stdio JSON-RPC） |
| [omnara-ai/omnara](https://github.com/omnara-ai/omnara) | 3.5k | Apache-2.0 | 可自托管的托管 agent 平台 | 对标 Claude Managed Agents |
| [stravu/crystal](https://github.com/stravu/crystal) → Nimbalyst | 3k | MIT | 桌面 | 已改名，基本停更 |
| [coder/xum](https://github.com/coder/xum)（原 mux） | 2k | **AGPL-3.0** | 桌面 + VS Code 扩展 | 隔离的并行开发 |
| [coder/agentapi](https://github.com/coder/agentapi) | 1.5k | MIT | Go | 把终端 agent 包装成 HTTP API（基于终端仿真） |
| [johannesjo/parallel-code](https://github.com/johannesjo/parallel-code) / [agentbox](https://github.com/savannahfeder/agentbox) / [imbue-ai/sculptor](https://github.com/imbue-ai/sculptor) | 1.1k / 0.5k / 0.3k | MIT / GPL / MIT | 桌面 | 小型 worktree 并行工具 |

### 1.1 已经收敛的「行业标配」[判断]

几乎所有项目都已具备，C3Code 不做就没有竞争力：

- 用户自带订阅，驱动本机已登录的 Claude Code、Codex 等 CLI
- 每个任务一个 git worktree，多个 agent 并行
- diff 审阅，一键 commit、push、开 PR
- 手机或远程访问（直连、隧道或 relay）
- 一个 agent 拆任务、委派给其他 agent，通常通过 MCP 工具反向调用宿主

### 1.2 三种 agent 接入路线

| 路线 | 代表项目 | 优点 | 缺点 |
| --- | --- | --- | --- |
| **终端 / PTY 包装** | claude-squad、agentapi、Orca（终端模式）、parallel-code | 什么 CLI 都能接，原生 TUI 体验 | 拿不到结构化事件；审批、diff、用量都看不见，只能靠 worktree 圈住 |
| **结构化 SDK / 协议** | T3 Code、Orca（Chat 模式用 Claude Agent SDK）、vibe-kanban executors、ACP | 有流式消息、工具卡片、审批、可回滚 | 每个 agent 都要写适配器，还得跟着上游协议变化 |
| **CLI 包装 + 同步** | Happy | 手机端体验好，端到端加密 | 能力受限于被包装 CLI 自己的输出 |

**[判断]** 最好的方案是 Orca 和 T3 的做法：**结构化路线为主，终端路线兜底**，同一条线程能在两种界面之间切换。这和 Viden 的 `gate_strength: full / cooperative / containment` 是同一个想法。

### 1.3 许可证提醒 [事实]

opcode、claudecodeui、claude-squad、coder/xum 是 AGPL-3.0，**不能把它们的代码复制进 MIT 或闭源项目**，只能参考思路。T3 Code、Orca、Happy、OpenHands、Paradev 是 MIT，vibe-kanban、emdash 是 Apache-2.0，可以复用代码，但要保留版权声明，并且不能用对方的品牌。

---

## 2. Viden 的经验

### 2.1 Viden 现状 [事实]

- 2026-04-08 首次提交，至今 1008 个 commit。Rust workspace（edition 2024）：`crates/` 约 16 万行，GUI（Tauri）约 9.3 万行，TUI 约 3.9 万行。302 篇 Markdown 文档，中英成对。
- 当前版本线：Core 0.3.8、TUI 0.3.6、GUI rc.6。0.1.30 已发布到 Homebrew。
- 定位：「本地优先的编程 Agent cockpit」。它**既有自研 agent**（DeepSeek、OpenAI、Anthropic、OpenAI 兼容网关、Ollama，加上文件、shell、Git、LSP、Web 工具），**又能监督外部 agent lane**（Codex、Claude、tmux、PTY、ACP）。

### 2.2 被验证、C3Code 应该继承的设计

| Viden 的设计 | 为什么值得带走 | T3 Code 里对应的做法 |
| --- | --- | --- |
| Core 持有全部业务状态；TUI 和 GUI 只消费同一套 command/event/snapshot/replay 契约 | 这是多端和远程的前提 | 「环境拥有一切，客户端只是遥控器」 |
| JSONL 作为权威事实，只追加；SQLite 是派生的、可以重建 | 可审计、可回放 | 事件和投影在同一个事务里写入（见 3.2 的取舍） |
| 「权限先于变更」做成结构性的拦截器（`PermissionBackstopInterceptor`），不靠每个调用点自觉 | 防止有路径漏掉审批 | 每个 RPC 都声明并检查 scope |
| 「模型可见即已记录」：provider 请求里的每个字节都能从 transcript 重建，并有契约测试 | 审计和复现 | 无直接对应，**可以成为差异点** |
| 中断的 turn 合成闭合（悬空的 tool call 补一条结果） | 多个 provider 会直接拒绝这种请求 | 恢复时让 effect 退役，崩溃续跑有次数上限 |
| `gate_strength`：native = full，ACP = cooperative，terminal = containment，并在 UI 上常显 | 让用户知道「这条 lane 的输出能信几分」 | **T3 没有，是差异点** |
| ACP 的权限只是协作性的：不合作的 agent 照样直接写盘，所以必须用 worktree 隔离加退出时的 diff 门兜底 | 安全边界要靠隔离，不能只靠协议 | T3 只开放 Provider 原生支持的权限模式 |
| Codex app-server 的实测问题：可能在审批事件到达之前就改了工作区，所以给写入加了 guard | 结构化协议也不可盲信 | T3 只依赖 Codex 原生的审批语义 |
| Evidence / MergeGate / verifier（独立 session、默认拒绝、verdict 必须附可复核的证据）、预算硬停、loop 就绪度 L0–L3 | 回答「做完的活算不算数」 | **T3 只有 diff 审阅，没有这一层，是差异点** |
| 先冻结前端契约，再让多个客户端并行开发 | 避免各端自造状态 | 契约单独成包，版本独立，靠能力协商 |

### 2.3 代价与教训 [判断，基于仓库现状推断]

1. **范围翻倍**。自研 harness（provider 适配、tool calling、LSP、上下文与成本引擎）本身就是 Claude Code 或 opencode 级别的工程，Viden 还在同一个仓库里做外部 agent 编排。T3 FAQ 第一条就是「T3 Code 不是 harness」。**C3Code 应该把「自研 agent」整个砍掉**；真想要「原生 agent」，就把 opencode 或 DeepSeek 驱动的 agent 当成一个 provider 接进来。
2. **终端优先，导致远程和手机这条主线缺席**。Viden 的副屏、lane 监控都很强，但都只在本机终端里。同类头部项目的增长都来自远程和多端。TUI 做完再做 GUI，又引出了 V3 Core 切分、CoreClient 迁移、GUI 框架门禁（Tauri 和 GPUI 对比 spike）这一整轮返工。
3. **文档和流程比代码先膨胀**。302 篇中英成对文档，架构评审自己就发现了 7 处「文档之间的契约分叉」，比如 MergeGate 有两套状态机、0.3.x 的版本语义有三种说法。T3 的做法相反：**只给「代码表达不了的决策和约束」写内部文档**，绝不写功能清单或流程叙述。
4. **门禁太重**。zero-bug gate、release gate、截图门禁、中英文档门禁同时在跑，适合成熟产品，不适合还在探索期的产品。C3Code 早期应该只保留 T3 式的「只检查改动」（`check:changed`）、回放 provider 驱动的场景测试，再加上线上数据预算。
5. **并行开发要先有契约 checkpoint**。Viden 的 Core → TUI/GUI 分支模型本身是对的，教训是契约要更早、更小地冻结。

---

## 3. C3Code 建议方案

### 3.0 目标用户与主要场景

> 依据：五个头部项目的文档和代码所强调的方向，加上 Viden 的 HN 需求调研（`viden/docs/code-agent-hn-demand-radar-2026-05-28.zh-CN.md`）。这些项目都没有公开使用占比数据，所以下表是**推断**，不是实测数据。

**目标用户** [判断]：同时跑 3–10 个 agent 的个人开发者和小团队。他们花在「审阅 agent 产出」上的时间已经多于自己写代码，并且同时用着两个以上的订阅（Claude、Codex 等）。**这些用户有订阅，不代表 C3Code 可以使用它们**，见 [接入检查](work/m1-collab/results/CLI-FINDINGS.md) 第 2 节。

| 场景 | 用户在做什么 | 依据 | C3Code 优先级 |
| --- | --- | --- | --- |
| 并行多任务 | 一个人同时开多个 agent，各自在独立 worktree 里工作 | 五个项目的核心卖点都是「每个任务一个 worktree」 | **核心** |
| 审阅与交付 | 看 diff、行内评论反馈给 agent、commit、开 PR、盯 CI | Vibe Kanban：「工程师大部分时间花在规划和审阅上」 | **核心**（「可验证」的主战场） |
| 拆分委派与交叉评审 | 一个 agent 拆任务，其他 agent 实现，再换一个 agent 来评审 | Orca 编排指南把「让 Codex review 并汇报」列为标准用法；T3 `delegate_task` | **核心**（见 3.6） |
| 离开电脑时远程审批 | agent 停在审批或提问上，用户在手机上处理 | T3 首页图就是手机审批 Codex 命令；Happy 整个产品围绕这件事 | 高（M10） |
| 多订阅统一入口 | 在一个界面切换 Claude、Codex 等，额度用完换另一个 | T3 FAQ（自带订阅、Claude 5 小时限额） | **没有确认**：订阅登录受官方规则限制，不能承诺从 M1 起支持，见 [接入检查](work/m1-collab/results/CLI-FINDINGS.md) |
| agent 跑在远程机器上 | agent 跑在高配主机或 VPS，用户从笔记本连上去 | T3 后台服务、Orca SSH 主机、Paradev 云 workspace | 中（M10 以后） |
| 自动化 | issue 自动变 PR、定时任务、webhook | Orca bots、T3 workflows | 低（暂不做） |

**HN 调研里的痛点**，正好对应上面这些场景：多 agent 时看不清每个 agent 在做什么；上下文管理；成本和限额；凭据的信任边界在哪里。

**C3Code 要回答的核心问题**：在「并行多任务」「审阅与交付」「交叉评审」这三个场景里，用户真正想知道的是「这份改动我能不能不逐行重看就合并？」C3Code 的每个功能都应该服务于回答这个问题。

### 3.1 定位候选（请选一个或改写）

| 候选 | 一句话 | 和 T3 Code 的区别 |
| --- | --- | --- |
| **A. 可验证的控制平面**（推荐）[判断] | 「不只让 agent 干活，还要能证明活干对了」 | 门控强度可视、Evidence/MergeGate/verifier、AI 行归因、预算硬停、可审计的 transcript |
| B. 面向国内的控制平面 | 国产 CLI 和模型一等支持，远程不依赖海外基础设施 | T3 Connect 依赖 Cloudflare + Clerk，在国内能否稳定访问**未验证**，需要实测 |
| C. 轻量版 T3 | 同样的功能，10% 的代码量 | 难以形成差异，用户为什么不直接用 T3？ |

A 和 B 可以叠加。

### 3.2 架构骨架 [判断]

```
  客户端（Web 优先 → 桌面壳 → 手机）
     │  只渲染投影、只提交命令；共享 client-runtime
     │  WebSocket RPC + 订阅（shell / thread / 命令输出单独通道）
  ┌──▼────────────────────────────────────────────┐
  │ C3 server（= 环境，跑在有代码的那台机器上）          │
  │  传输层（WS / HTTP / MCP / CLI）→ 领域服务            │
  │  编排：Command → decide(纯函数) → 单事务提交            │
  │        { events, projections, receipts, outbox }    │
  │        → EffectWorker 执行副作用 → 结果回灌为命令         │
  │  门控：Permission(事前) ─ Budget(事前) ─ Evidence/Gate(事后) │
  │  Lane 适配：Claude │ Codex app-server │ ACP │ 终端兜底   │
  │           每条 lane 声明 capabilities + gate_strength  │
  │  Git：worktree / turn diff / 隐藏 ref checkpoint / PR  │
  │  存储：SQLite（append-only 事件表 + 投影）               │
  └───────────────────────────────────────────────┘
```

关键取舍：

- **存储只用一个**：SQLite 里放一张只追加的事件表，投影写在同一个事务里，副作用走 outbox（T3 的做法）。这样不再维护「JSONL 权威 + SQLite 派生」两个存储之间的一致性；Viden 要求的「只追加、可审计、可回放」由事件表加导出 JSONL 来满足。
- **Lane 统一契约**（Viden 的设计）加**能力声明**（T3 的做法）：编排层不按 Provider 名字分支。
- **事后信任链**是差异点：每个 run 结束后产生 Evidence（diff、测试命令和输出、权限快照）；verifier 在独立 session 里给出 verdict；MergeGate 状态机决定能否合并。auto-merge 默认关闭。
- **AI 行归因**（已定，2026-11-27；思路来自 Orca 的 Attribution）：记录每一行是谁写的，审阅时让人只盯 agent 写的部分。
  - 采集：结构化 lane 从文件修改事件里拿到精确的行范围；终端 lane 用 hook（如 Claude 的 PostToolUse）拿行范围，hook 缺席时退化为「两个 turn checkpoint 之间的改动全部记为该 agent」，并标注精度较低。
  - 人改过 agent 写的行，归属翻转为人；归属随 rebase、merge 时的行移动一起更新。
  - 存储：作为证据的一部分存在事件表里，不写进工作区文件。
  - 输出：diff 行号栏标记 AI 行；PR 描述附上 AI 行比例和文件分布；合并时可以选择写进 commit trailer 或 git notes。
- **能力做成服务方法**，同时暴露给 UI 和 MCP，agent 才能委派任务、开 PR、请求审批。
- **线上数据预算从第一天写进测试**：快照不带原始工具输出，命令输出走单独的通道，按需订阅。

#### 技术方案：参考 T3，使用 Effect（已定，2026-11-30）

参考 T3 的技术选型和架构骨架，**不 fork，也不照搬它的全部功能**。T3 的做法来自快照 `c959fac` [事实]，C3Code 的做法是设计决定 [判断]。

| 部分 | T3 的做法 | C3Code 的做法 |
| --- | --- | --- |
| 服务端 | Effect 服务和 Layer，传输层只做转换 | 相同；能力写成服务方法，供 RPC、MCP 和 CLI 共用 |
| 契约 | `packages/contracts` 只依赖 `effect`，用 Effect Schema | 相同；Effect Schema 是线上契约的唯一来源 |
| 通信 | Effect RPC over WebSocket，JSON 序列化 | 相同；命令输出走单独的通道 |
| 存储 | `effect/sql` 加基于 `node:sqlite` 的客户端 | 相同；事件、投影、回执和 outbox 在同一个事务里提交 |
| 客户端状态 | `client-runtime` 加 Effect Atom | 相同；v0.1 只做 Web 需要的部分 |
| MCP 工具 | `effect/ai` 的 `Tool`、`Toolkit` 和 `McpSchema`，**并给 Effect 打了补丁** | 用未打补丁的 Effect 定义基础工具，不用 Zod；早期不做 MCP Events。T3 的其他 MCP 功能能否不靠补丁运行，**还没有验证** |
| Codex / ACP | 自己的 Effect 客户端（`effect-codex-app-server`、`effect-acp`），含生成的 schema | Codex 和 ACP（dsh、Antigravity）在 v0.1，其他 ACP agent 在 M11-2；届时评估复用 T3 的 MIT 代码（保留版权声明） |
| Claude | Claude Agent SDK 封装在适配器里 | 相同；Promise 和异步流只留在适配器边界 |

- **Zod 只作为 SDK 的依赖**：Claude Agent SDK 的 peer dependency 要求 `zod ^4`，还要求 `@anthropic-ai/sdk >=0.93.0` 和 `@modelcontextprotocol/sdk ^1.29.0`（2026-12-01 核对）。C3Code 自己的代码也不导入后两个包。T3 的 `apps/server` 也声明了 Zod，但源码里没有导入它。C3Code 同样安装它来满足依赖，自己的代码不导入 Zod，契约只用 Effect Schema。
- **决策函数仍是普通的 TypeScript 纯函数**：输入当前状态和命令，输出事件和 outbox 意图。它不做 I/O，也不依赖 Effect 服务，可以单独测试。时间和 ID 由外部传入。
- **统一版本**：`effect` 和所有 `@effect/*` 包固定为同一个确切版本，一起升级。T3 快照用 4.1.5，npm 最新版是 4.1.7（2026-11-30 查询）。M0 测试了 4.1.5 和 4.1.7，两个版本都通过了本机检查，**选用 4.1.7**。
- **从未打补丁的 Effect 开始**：T3 的 4.1.5 带有补丁 [事实]。`effect` 的补丁有 4,140 行（大部分是编译产物），加入了 MCP Events 扩展（SEP-3415），改动包括 webhook 和部分客户端的兼容处理；`@effect/platform-node-shared` 的补丁让 T3 能在 worker 线程里启动 Windows 进程；`@effect/vitest` 的补丁用于适配 Vite+：把 `vitest` 的导入改成 `vite-plus/test`，并去掉对 Vitest 的 peer dependency。官方版本本来就支持 Vitest 5，M0 已确认分别安装工具时不需要这个补丁。C3Code 只有在 M0 证明确实需要时才加补丁，并记录原因和移除条件。
- **降低学习成本**：参考 T3，在本地保留一份版本一致、只读的 Effect 源码和 `LLMS.md`，供开发者和 agent 查阅。写一页简短的 Effect 约定，范围限于服务、错误、资源释放和运行边界。早期不照搬 T3 的整套自定义 lint 规则。

**工具链（已定，2026-11-30）**

分别安装各个工具，不用 Vite+。Orca 也使用 pnpm、Vite、Vitest、Oxlint、Oxfmt 和 TypeScript 7 [事实]。

| 用途 | 选择 |
| --- | --- |
| 包管理和任务 | pnpm workspace；包的数量还少，先不加 Turborepo |
| Web 开发和构建 | Vite |
| 测试 | Vitest |
| 代码检查和格式化 | Oxlint、Oxfmt |
| 类型检查 | `effect-tsgo tsc`，基于稳定版 TypeScript；CI 再运行一次普通的 `tsc --noEmit` 作为对照 |

- **不用 `tsrs` 做类型检查**：T3 运行的是 `effect-tsgo tsrs`。npm 上最新的 `tsrs` 和 `effect-tsgo` 支持的所有 `tsrs` 版本都是 beta；Vite+ 1.8.0 也固定使用 `tsrs` beta（2026-11-30 查询）[事实]。
- **不用 `effect-tsgo patch`**：直接运行 `effect-tsgo tsc`，不修改 `node_modules`。需要 Effect 的 lint 规则时，用 `effect-tsgo oxlint --type-aware` 运行 Oxlint。
- **M0 的起始版本**：TypeScript 7.0.2、`@effect/tsgo` 0.74.1、Oxlint 1.95.0；如果 Oxlint 需要类型信息，再加 `oxlint-tsgolint` 7.0.2009。这些版本都在 `effect-tsgo` 0.74.1 的支持列表里。npm 最新的 Oxlint 1.96.0 **不在列表里**，先不要升级。
- **版本管理**：所有工具固定确切版本，并提交 lockfile。上面这组工具一起升级，升级前先核对支持列表。Node 使用 26.13.1，其他工具的版本见 [release-plan.md](release-plan.md) 4.2，M0 的结果也在那里。
- **服务端使用 `tsdown` 0.23.7 打包**，已在 M0 中通过测试。CLI 的打包方式和怎样发布给用户还没有验证。

**契约解码规则**

Effect Schema 默认会**删除未知字段**。在 T3 使用的 4.1.5 里，`onExcessProperty` 只有 `ignore` 和 `error` 两个选项，没有「保留」。所以要按数据用途分别处理：

1. **命令和 TaskContract 严格解码**：使用 `onExcessProperty: "error"`，并测试嵌套字段。每个 RPC 命令都要加 `Rpc.ParseOptions`，每个 MCP 工具都要加 `Tool.Strict`，并用测试检查有没有漏掉（M0 已确认不需要补丁）。带类型的 RPC 客户端会先删除未知字段再发送，所以测试 server 时要发送原始消息。否则旧版服务端可能悄悄删掉新的安全限制（例如 `deniedPaths`），然后照常执行。新增命令字段即使是 optional，发送前也要先确认对方支持。
2. **先保存原文，再解码**：agent 的原始消息和证据以原文保存，不能用解码或重新编码的结果覆盖。保存前按密钥处理规则脱敏，并记录脱敏位置；这里的原文指脱敏后的版本。
3. **需要保留未知字段的地方要明确声明**：用 `Schema.StructWithRest` 加 `Schema.Record(Schema.String, Schema.Unknown)`，嵌套对象也要分别处理。
4. **不能直接用 T3 的 `ForwardCompatibleUnion` 保存证据**：遇到未知类型时，它只保留类型名，丢弃其他内容，而且不能重新编码；`ForwardCompatibleUnionArray` 会直接去掉未知项。它们只适合显示。C3Code 的界面用「不支持的事件」占位，并能查看已保存的原文。
5. **影响状态或合并的未知事件必须停止处理**：服务端重建状态、verifier 给出结论或 MergeGate 判断时，不能跳过看不懂的事件。
6. **给非 TypeScript 客户端导出 JSON Schema**：使用 `Schema.toJsonSchemaDocument`，并在 CI 里检查变化。自定义检查不一定能完整导出，所以服务端仍要完整校验。

### 3.3 Provider 接入顺序 [判断]

1. **Claude Code**：用户最多。用 Claude Agent SDK（TS）或 `claude` CLI 的 stream-json。
2. **Codex**：`codex app-server` JSON-RPC。Viden 已有协议探测和映射的经验，记得保留写入 guard。
3. **通用 ACP**：一个适配器覆盖 Grok Build、Cursor、OpenCode、DeepSeek Harness 等；严格遵守 ACP 规范，不针对任何 agent 写特例。
   - **Grok Build、Cursor 和 OpenCode**（已定，2026-11-30，M11；详细要求见 [release-plan.md](release-plan.md) 2.5）：

     | Agent | 启动命令 | 注意事项 |
     | --- | --- | --- |
     | Grok Build | `grok --no-auto-update agent stdio` | T3 用 xAI 的扩展跟踪后台任务，通用 ACP 看不到这些信息。后台任务可能在取消后继续运行 |
     | Cursor | `agent acp`（ACP Registry 中是 `cursor-agent acp`） | **Cursor 已在 2026-11-30 更名为 Grok Build**。官方说调用 `agent` 的自动化可以继续使用，但没有说明 `agent acp` 的后续安排 |
     | OpenCode | `opencode acp` | 官方 ACP 文档最完整，支持恢复、fork、会话列表，以及一次性允许、始终允许和拒绝 |

     这三个 agent 都标为 `cooperative`，必须使用 worktree 和退出时的 diff 门。
   - **DeepSeek Harness（`dsh`）**（已定，2026-11-30；**2026-12-03 提前到 v0.1 的 M4**；依据见 [deepseek-harness-comparison.md](deepseek-harness-comparison.md)）：
     - 用 `dsh --profile acp` 启动，不写专用驱动。
     - 门控强度为 `cooperative`。dsh 自带的沙箱只限制文件，不限制网络，所以只作为附加证据，不能据此升为 `full`。
     - 没有收到审批请求不等于没有改动文件，仍然必须使用 worktree 和退出时的 diff 门。
     - 它的 ACP 服务不支持 transcript 回放和 fork，所以 C3Code 要自己保存完整事件，并如实声明这两项能力不可用。
     - dsh 还是预览版：固定并记录测试过的版本，用录制的回放 fixture 做兼容测试。
   - **Antigravity（`agy`）**（2026-12-03 决定在 v0.1 的 M4 接入）：Google 的官方 ACP agent。
     - T3 Code 给它写了专用的 ACP 适配器（[t3code-research.md](t3code-research.md)），说明它需要 ACP 规范以外的处理。这和上面「不针对任何 agent 写特例」有冲突，M4 先查清需要哪些处理，再决定写成能力声明还是少量专用代码。
     - 自带子 agent，T3 只能只读查看；开始时会在工作区建 `.gemini/skills` 和 `.agents/skills`，还会加载全局技能。M4 要查清这些能否关闭。
     - 登录方式有 Google 账号、Gemini Enterprise、Gemini API key 和 Vertex AI。**使用规则（2026-12-03 查）**：官方条款明确允许通过 ACP 调用未修改的 agy，禁止复用它的 OAuth 凭据、修改或绕过运行时、把它当模型代理、多人共用。详见 [v0.1-plan.md](v0.1-plan.md) 5.1，发布前再核对一次。
4. **终端 lane 兜底**：PTY 加 worktree 围栏，`gate_strength = containment`。
   - **Grok Bot 不属于以上任何一种 lane**（已定，2026-11-30，M11）。它运行在 xAI 的云端电脑上，官方文档里没有找到让外部程序启动或控制它的方法，但它可以作为 **MCP 客户端**连接 C3Code。所以是 **Grok Bot 调用 C3Code**，C3Code 不启动 Grok Bot。要求见 [release-plan.md](release-plan.md) 2.6。
5. 如果走定位 B，再加国产 CLI 和模型（经 ACP 或 opencode 接入优先）。

### 3.4 里程碑（按依赖排序，不估工期）

> v0.1 的详细范围和发布条件以 [ui-design.md](ui-design.md) 为准（已采用，2026-11-30）。
> **2026-12-03 重新编号**：v0.1 剩下的工作为 M2–M8；原来的 M2、M3、M4 顺延为 M9、M10、M11。本文 2026-12-03 以前的决定记录已按新编号改写。

| 里程碑 | 范围 | 完成标准 |
| --- | --- | --- |
| **M0 技术验证（已完成，2026-12-01）** | 用未打补丁的 Effect 做一条最小流程：Web 请求 → Effect RPC → 写入 SQLite → 实时更新界面；再加一个基础 MCP 工具。使用 [release-plan.md](release-plan.md) 4.2 的版本，测试从 Effect 4.1.5 升级到 4.1.7，并选定打包工具。用 Node 26.13.1 开发，CI 还要测试 Node 24.22.3 | ① 流程和 MCP 工具都能运行；v0.1 不支持 Windows，所以不要求在 Windows 上通过。② `effect-tsgo tsc` 和普通 `tsc` 都能通过正确的代码，并且 `effect-tsgo` 能查出故意加入的 Effect 错误。③ 全新安装后，Vitest、代码检查和生产构建都能通过。④ 确认项目进程使用 Node 26.13.1，`node:sqlite` 通过事务、崩溃恢复和备份测试。⑤ 记录选定的版本和结果。**全部通过后才开始 M1**。如果是工具链的问题，就试 Vite+；如果是未打补丁的 Effect 的问题，就重新评估如何使用 Effect |
| **M1–M8 核心多 agent 协作**（v0.1） | server + Web；Claude 和 Codex 两个适配器，**DeepSeek Harness 和 Antigravity 通过 ACP 接入**（2026-12-03 决定）；Provider 实例和凭据隔离；主 agent、执行 agent 和审阅 agent；计划确认、并行工作、提问、审批、返工、停止和恢复；基础任务合同、团队消息和消息队列；独立 worktree、查看改动、检查范围、合并、处理冲突和审阅；保存到本地新分支；事件存储和 outbox；**本机安全**。分成 8 步，详见 [v0.1-plan.md](v0.1-plan.md)（已采用，2026-12-03）：**M1 协作接口验证（已完成，2026-12-03）**、M2 开工准备、M3 工具和审批验证、M4 ACP 接入验证（dsh、Antigravity）、M5 server 核心、M6 Git 层、M7 Web 界面、M8 发布前 | 协作接口和 [ui-design.md](ui-design.md) 6.2 的全部条件都通过；未认证或来源不对的 HTTP 和 WebSocket 请求都会被拒绝；不显示「已验证」 |
| **M9 Git 工作流**（v0.2） | turn diff、**行内评论**、隐藏 ref checkpoint 和回滚、GitHub PR；项目命令由人批准原文；ignored 文件可共享或复制；**基础证据记录** | 两个并行任务可以分别回滚；证据能对应到具体的代码版本，代码变化后会标为过期；不显示「已验证」 |
| **M10 远程**（v0.3） | 配对 token（局域网、Tailscale）、scope 授权、手机适配的 Web（先做 PWA，不做原生 App） | 手机浏览器能审批正在桌面机上运行的 agent；撤销设备后，已有连接立即失效；没有对应 scope 的请求会被拒绝 |
| **M11-1 可信合并**（v0.4） | 完整证据、gate_strength 徽标、退出时的 diff 门、独立 verifier、MergeGate、PR 证据摘要、只读的 GitHub CI 状态 | 证据缺失或过期、verifier 拒绝或出错、代码在验证后有变化时，都不能通过 MergeGate；实现者不能验证自己的工作 |
| **M11-2 更多 agent 和归因**（v0.5） | 通用 ACP 适配器（Grok Build、Cursor 和 OpenCode；DeepSeek Harness 已提前到 v0.1）；AI 行归因 | 三个 agent 都通过测试，有任何一个没通过，都要先由用户决定怎么处理；没有审批请求的文件改动也能被发现 |
| **M11-3 预算和对外协作**（v0.6） | 按 token 和费用停止；完整的 ContextBundle；对外 MCP 和 CLI；Grok Bot 通过 MCP 接入 | 整个团队共用一个预算，执行 agent 不能超出；看不到用量时，不能声称能限制费用；重复的外部请求不会重复创建任务；Grok Bot 通过安全和连接测试 |
| **M11-4 终端 agent**（v0.7） | 独立的 PTY daemon、终端 lane、hook 和 OSC 7501、基于 hook 的 AI 行归因 | 重启 UI 或 server 都不会中断终端里的 agent；终端 lane 始终标为 `containment` |
| **稳定版**（v1.0） | 不加新的大功能，完善可靠性、升级和文档，并通过独立的安全审查 | 见 [release-plan.md](release-plan.md) 2.3 |
| 之后 | 桌面壳（Tauri 或 Electron）、原生手机 App、自建 relay、workflow 和定时任务、ACP 反向暴露 | 视用户反馈决定 |

### 3.5 工程纪律（取 T3 和 Viden 之长）[判断]

- 契约单独成包，用 Effect Schema；只增不改，新字段一律 optional。optional 不等于可以忽略：命令要严格解码，新字段发送前要先确认对方支持（见 3.2 的契约解码规则）。
- 内部文档只写决策和陷阱，不写功能清单；一个概念只有一个出处，避免 Viden 那样的契约分叉。
- 测试：回放 provider（Viden 的 `fallback`、T3 的 `Replay (dev)`）驱动真实编排；禁止用 sleep 或轮询来等待，要 drain worker。
- 检查只覆盖改动范围；早期不设 zero-bug 这类重门禁。
- 把 T3 `AGENTS.md` 里「三种伤害自己的方式」写进 C3Code 的 AGENTS.md：不按名字杀进程、不碰正在使用的生产数据库、不把 origin 写死进前端 bundle。

### 3.6 多 agent 上下文共享与任务协调

#### 业界的两种协作方式 [事实]

| 方式 | 上下文怎么共享 | 代表 |
| --- | --- | --- |
| Agent 自带子 agent（Claude 的 Task、Codex 的协作 agent） | 在 agent 内部完成；宿主只负责展示，审批冒泡到父线程 | T3、Orca 都只做展示 |
| 通过宿主协调 | 父 agent 当 coordinator，通过 MCP 工具或 CLI 调用宿主去启动子 agent，宿主负责传递消息 | T3 的 `delegate_task / task_status / task_cancel`；Orca 的 `orca orchestration` CLI；Paradev 的 `paradev` CLI；Vibe Kanban 的 MCP 工具（`create_issue`、`create_session`） |

#### 上下文共享的已验证做法 [事实]

1. **子 agent 不继承父 agent 的历史，只拿一份自包含的任务说明**。T3 的 `delegate_task` 工具描述里写明「只给 `task`，不带父线程历史」；Orca 要求每份 spec 写清楚目标、改什么、约束、允许修改哪些文件、用什么证据证明完成。说明里不放任何密钥。
2. **需要更多上下文时按需拉取，而不是提前塞进去**。T3 的子 agent 用线程读取工具（`t3_thread_read`）读其他线程；Orca 的 coordinator 用 `worker-read` 读 worker 的最近输出。
3. **结果以「摘要 + 证据」的形式回传**。T3 的 `task_status` 返回摘要，读取后标记为已送达；Orca 的 worker 用 `worker_done` 汇报结果、证据和阻塞项，并以此结束任务。
4. **文件可以按任务隔离，但两家都不默认隔离**。T3 的 `delegate_task` 默认是 `isolation:'shared'`，和父线程共用目录；指定 `isolation:'worktree'` 才从父线程的当前提交新建 worktree，不含未提交的改动。Orca 的编排指南建议先用 `--worktree current`，用户要求或共用会冲突时才用 `--worktree new-child`。隔离后，代码通过 Git 分支合并。T3 的 merge back（`thread.merge_back`）合并的是对话上下文，不是代码。
5. **中途切换 Provider 时，按预算转交历史**。T3 默认约 16k token，优先保留原始需求、最近几轮和命令结果；省略的部分留下引用，agent 需要时可以去查。

#### 任务协调的已验证做法 [事实]

| 机制 | 做法 |
| --- | --- |
| 事件驱动唤醒，禁止轮询 | coordinator 派发任务后结束本轮；子 agent 完成或提问时，宿主唤醒它。Orca 明确禁止写轮询脚本 |
| 信箱 | `send` 引导 worker；`ask` → `reply` 带消息 ID；coordinator 答不了的问题转给用户 |
| 任务依赖与并发 | Orca 有 Run 和 Task 依赖关系，同时最多启动约 4 个 worker；Vibe Kanban 用 issue 关系和子 issue |
| 权限和停止向下传递 | T3 中子 agent 的权限模式永远不超过父线程；父线程 Stop 时子任务一起停 |
| 幂等与失败处理 | 每个请求带 ID，重试时不换新 ID。worker 没汇报就停了，Orca 会发一个带原因（`lost` 或 `exited`）的升级通知；已报告失败的任务不能标成完成 |
| 决策门 | Orca 的 decision gate：需要人来决定后才继续 |
| 跨机器 | T3 可以把任务委派给已链接的另一台机器（peer link）；Orca 用 `--on <server>` |

#### C3Code 的设计 [判断]

把上面的做法改造成可验证的结构：

```
 coordinator agent ──(MCP 工具 / c3 CLI)──▶ C3 server
   │ dispatch(TaskContract)                    │ 记录 Dispatch 事件 + ContextBundle
   │                                           ▼
   │                              worker agent（独立 worktree，lane 声明 gate_strength）
   │                                           │ ask / report（都经过信箱，存为事件）
   │◀────── 唤醒（完成 / 提问 / 升级）───────────────┤
   │                                           ▼
   │                              Evidence（diff、测试命令和输出、权限快照）
   │                                           ▼
   │                              Verifier（独立 session，默认拒绝）→ verdict
   │                                           ▼
   └──────────── 结果摘要 + verdict ◀──── MergeGate（冲突检测 → 合并 worktree）
```

- **TaskContract**（Effect Schema，严格解码）：`goal`、`allowedPaths`、`constraints`、`acceptance`（必须提交哪些证据，例如哪些测试命令）、`budget`（token、时长、轮次）、`isolation`（`current | worktree`）、`agent` 和 `model`、`parentDispatchId`、`idempotencyKey`。
- **ContextBundle 按每次派发构建，并存为证据**：里面是任务说明、引用的文件和线程片段、哪些内容被省略以及原因。之后可以审计「子 agent 到底看到了什么」。
- **所有通信都走宿主的信箱，存成事件**：`dispatch.created`、`message.sent`、`question.asked/answered`、`report.submitted`、`verdict.issued`、`dispatch.settled`。可以回放和审计，不允许 agent 之间私下传话。
- **结束状态要经过验证**：worker 汇报 → 证据完整性检查（缺少 diff 或测试证据的只能标 `unverified`）→ verifier（不能和实现者在同一个 session）给出 `approve | reject | escalate_human` → MergeGate。只要两个任务的 `allowedPaths` 有重叠，或改动路径实际发生冲突，就提前提示。
- **继承下来的规则**：子 agent 的权限不超过父 agent；Stop 向下传递；v0.1 中整个任务最多返工 2 次，之后由用户决定；事件驱动唤醒，禁止轮询；同时运行的 worker 数量有上限。
- **入口**：同一组能力既通过 MCP 工具暴露，也通过 `c3` CLI 暴露，任何 agent 都能当 coordinator；UI 上的「委派」按钮调用的也是同一个服务方法。
- **里程碑**（和 3.4 一致）：本节是完整设计，会分阶段实现。**v0.1** 交付单层委派、基础任务合同、团队消息、新会话审阅和固定限制，具体规则以 [ui-design.md](ui-design.md) 为准；**v0.4** 交付完整证据、verifier 和 MergeGate；**v0.6** 交付按 token 和费用停止、完整的 ContextBundle，以及对外 MCP 和 CLI。任务依赖图和跨机器委派放到 v1.0 之后。

---

## 4. 技术栈取舍

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| **S1：Rust Core（复用 Viden 的 crates）+ TS 客户端** | 直接复用 Viden 的 session、permissions、lanes、agents（ACP、Codex）、Tauri GUI 和设计资产；单二进制分发，性能好 | Claude Agent SDK 只有 TS 和 Python 版，只能走 CLI stream-json；客户端类型要从 Rust 生成（ts-rs/specta）；手机端要另写 |
| **S2：全栈 TypeScript（T3 式）** | server、Web、桌面、手机共用契约和 client-runtime；Claude Agent SDK 原生可用；可以直接借鉴 T3 和 Orca 的 MIT 代码 | Viden 的 Rust 资产基本作废；Node 进程的内存和性能要下功夫 |
| **S3：fork T3 Code，换上自己的品牌** | 第一天就拥有完整功能 | 127 万行 Effect 代码，学习和维护负担极重；上游迭代极快，很难跟进；差异化功能要改进它最复杂的编排核心 |

**[判断]** 如果 C3Code 是 Viden 的下一代产品，选 S1：复用 Core，把 TUI 和 GUI 换成远程优先的 server 加 Web。如果 C3Code 是一个新产品，倾向 S2：TS 全栈，在 T3 的架构骨架上精简。不建议选 S3。

**最终选择（2026-11-30）：S2 + Effect。** 采用 T3 的技术选型和架构骨架，但不 fork，这样不用承担 T3 全部代码的维护成本。代价是 Effect 的学习曲线较陡；具体设计和应对办法见 3.2。

---

## 5. 需要你拍板的问题

1. ~~C3Code 和 Viden 是什么关系？~~ **已定（2026-11-27）：C3Code 是一个新产品，不复用 Viden 的 Rust Core。** 因此技术栈倾向 S2（全栈 TS）；Viden 只作为设计经验参考（第 2 节）。
2. ~~定位~~ **已定（2026-11-27）：定位 A「可验证的控制平面」，面向全球用户。** 国产 CLI 和国内可达的远程方案（定位 B）不进早期范围；Provider 接入顺序仍按 3.3 的 1–4 项。**例外（2026-11-30）**：DeepSeek Harness 通过通用 ACP 适配器接入，不需要专门开发，所以不受这条限制；这不代表启动定位 B。
3. ~~技术栈~~ **已更新（2026-11-30）：S2 全栈 TypeScript，参考 T3 使用 Effect 和 Effect Schema。** 这取代了 2026-11-27 的决定（普通 TS + Zod，不用 Effect）。命令决策仍是普通的纯函数；Zod 只用来满足 SDK 依赖。设计见 3.2。**工具链也已确定（2026-11-30）**：分别安装 pnpm、Vite、Vitest、Oxlint 和 Oxfmt，用 `effect-tsgo` 配合稳定版 TypeScript 做类型检查，不用 Vite+。这套方案已在 M0 中通过本机和 GitHub CI 的检查。
4. **品牌**：**已定改名**（2026-11-27），新名字待选。候选 Vouchline、Arbiterd 在 npm 和 GitHub 上都可用；域名和商标还没查。标语也要换掉（原标语和 T3 Code 一字不差）。
5. ~~AI 行归因~~ **已定（2026-11-27）：纳入差异化，M11 交付**，设计见 3.2。
6. ~~是否接入 DeepSeek Harness~~ **已定（2026-11-30）：作为通用 ACP agent 接入**，要求见 3.3。
   **M11 还要支持 Grok Build、Cursor、OpenCode 和 Grok Bot**（已定，2026-11-30）：前三个使用通用 ACP，Grok Bot 作为 MCP 客户端接入。开发前要重新确认 Cursor 和 Grok Build 的合并情况。
7. ~~通用 ACP 适配器放在哪个里程碑？~~ **已定（2026-11-30）：M11**。`cooperative` lane 需要 v0.1 的 worktree，并和 M11 的门控强度、证据、退出时的 diff 门一起交付；这些保护没有就绪之前，不开放 ACP agent。具体是 v0.4 完成这些保护，v0.5 开放 ACP agent。**2026-12-03 修改**：DeepSeek Harness 和 Antigravity 在 v0.1 接入，所以通用 ACP 适配器提前到 v0.1 的 M4；它们在 v0.1 需要哪些保护待定，见 [v0.1-plan.md](v0.1-plan.md)。Grok Build、Cursor 和 OpenCode 仍在 v0.5。
8. **版本计划已采用（2026-11-30）**：见 [release-plan.md](release-plan.md)。M11 拆成 v0.4–v0.7；v0.1 加入本机安全；v0.2 加入行内评论和基础证据；v0.4 加入只读的 GitHub CI 状态；M0 使用 Node 26.13.1。M0 的下载已经同意，以后新增依赖仍要单独确认。
9. **v0.1 范围已采用（2026-11-30）**：以核心多 agent 协作为重点，界面参考 Claude Desktop 的简洁风格，并借鉴 Orca 和 T3 Code，见 [ui-design.md](ui-design.md)。这取代了「先完成预算，再开放委派」的安排。v0.1 有固定限制，但不能保证费用上限。M1 的第一步是协作接口验证，真实测试要单独征得同意。
10. **v0.1 不支持 Windows（2026-12-01 决定）**：v0.1 要检查 agent 是否还有进程在运行，才能显示「已停止」，而 Windows 管理进程的方式不同，需要单独设计和测试。以后的版本是否支持还没有决定。M0 的其他条件都已通过，所以 **M0 已完成**。
11. **如实说明「已停止」的限制（2026-12-01 决定）**：「已停止」和「已中断」只表示没有找到仍在运行的进程，不保证所有进程都已退出。合并和保存前要再次检查进程和文件，但不能防止检查之后的改动。v0.1 不加入更严格的隔离。完整规则见 [ui-design.md](ui-design.md) 4.3.1。

---

## 资料来源

- GitHub 仓库及 API 数据（2026-11-27）：见第 1 节表格中的链接
- [Vibe Kanban 技术概览](https://quochuydev.github.io/tech-research/researching/vibe-kanban-overview.html)、[DeepWiki：vibe-kanban](https://deepwiki.com/BloopAI/vibe-kanban)
- [Happy README](https://raw.githubusercontent.com/slopus/happy/main/README.md)
- [Traycer：并行 coding agent 工具对比](https://traycer.ai/compare/best-parallel-coding-agent-tools)、[crystl.dev：Claude Code GUI 对比](https://crystl.dev/compare/claude-code-guis/)
- [Star History：claudecodeui](https://www.star-history.com/siteboon/claudecodeui)、[Star History：claude-squad](https://www.star-history.com/smtg-ai/claude-squad)
- Viden 仓库内文档：`README.zh-CN.md`、`CLAUDE.zh-CN.md`、`PLAN.md`、`docs/agent-orchestration-review-2026-07.zh-CN.md`、`docs/harness-direction.zh-CN.md`、`docs/gui-framework-decision.zh-CN.md`、`docs/codex-app-server-adapter.zh-CN.md`
