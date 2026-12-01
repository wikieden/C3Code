# 五个头部项目的架构深度对比：Orca / T3 Code / Vibe Kanban / Happy / Paradev

> 日期：2026-11-27。所有仓库都浅克隆到 `work/reference/<name>/` 只读阅读，没有安装依赖，也没有运行。
> T3 Code 的完整拆解见 [t3code-research.md](t3code-research.md)，本文只放它的对比摘要。
> 代码行数按 `.ts/.tsx/.rs/.swift/.kt` 粗略统计，不含 `node_modules`、测试和生成文件，只用来比较量级。
> 标注：**[事实]** 来自仓库、文档或 API；**[判断]** 是我的分析。

---

## 0. 一页结论

| | Orca | T3 Code | Vibe Kanban | Happy | Paradev（原 Superset） |
| --- | --- | --- | --- | --- | --- |
| ★（2026-11-27） | 140k | 81k | 29k | 25k | 17k |
| 许可 | MIT | MIT | Apache-2.0 | MIT | MIT |
| 量级 | 约 370 万行 TS | 约 127 万行 TS | 约 22 万行（Rust + TS 各半） | CLI 6.4 万 + server 3 万；原生 iOS 44 万、Android 31 万 | 约 86 万行 TS |
| 形态 | Electron「agent IDE」+ 手机 + 云 relay | Node server + Web/Electron/RN | `npx` 启动的本地 Web 服务 | CLI 包装 + 加密同步服务 + 原生 App | Electron + Next.js + Expo + 云 |
| Agent 接入 | **终端为主**（PTY + hook + OSC 7501），另有 native chat | **只走结构化协议**（SDK / app-server / ACP） | 每次运行都新起 CLI 进程，再把日志规范化 | 本地真实 CLI ⇄ 远程 SDK，两种模式切换 | **终端 agent + chat 会话分开**（PTY + hook；Claude Agent SDK / ACP） |
| 状态模型 | Profile 快照 + SQLite 缓存 | 事件溯源 + 投影 + outbox | SQLite 关系表 + 原始日志 + JSON Patch 流 | 端到端加密的消息存储（服务端看不懂内容） | chat：journal / projection / replay；云端 Postgres + Electric |
| 远程 | 云 relay 拼接 WebSocket；SSH、WSL、远程 orcad | 局域网、Tailscale、SSH、T3 Connect 隧道 | 云端配对 + relay 隧道 / WebRTC | 所有流量经加密中继服务 | relay（Hono）+ 云 workspace（Temporal） |
| 当前状态 | 活跃，迭代极快 | 活跃，迭代极快 | **2026-04 宣布停止商业运营**，转社区维护 | 活跃，手机端已改写为原生 | 活跃 |

**[判断] 对 C3Code 最重要的 5 个结论：**

1. **头部产品都同时支持「终端 agent」和「结构化 chat」两种接入**（Orca、Paradev、Happy；T3 是例外，只做结构化）。C3Code 的 `gate_strength` 正好能把两者统一：终端 lane 是 containment，结构化 lane 是 full 或 cooperative。
2. **每台机器一个常驻宿主进程，PTY 托管独立出来**，UI 重启不杀终端。Orca 的 daemon 和 orcad、Paradev 的 host-service 和 pty-daemon、Happy 的 daemon 都这么做。
3. **用 hook 低成本覆盖几十个 CLI**：Orca 给约 40 个 agent 装 hook，再用 OSC 7501 终端协议兜底，拿到「在跑 / 卡在审批 / 完成」状态。比给每个 agent 写结构化适配器便宜一个数量级。
4. **跨版本兼容是硬约束**：宿主和客户端版本不同步是常态。Paradev 用「tRPC 只增不改 + `MIN_HOST_SERVICE_VERSION`」，T3 用前向兼容 Schema 和能力协商。C3Code 的 Effect Schema 契约从第一天就要定好这条规则。
5. **体量和商业化的警示**：头部项目都是百万行级，而且明显大量由 agent 自己写，C3Code 不可能在功能面上追平。Vibe Kanban 有 2.9 万星，还是因为「找不到让团队兴奋的商业模式」停掉了商业运营。C3Code 需要一个尖锐的切入点（「可验证」），也要早想清楚可持续性从哪来。

---

## 1. Orca（stablyai/orca）

### 1.1 定位 [事实]

「Bots inside your agent IDE」：Electron 桌面应用。核心是在多个 workspace（worktree 或普通文件夹）里跑终端 agent，同一个会话可以在原始终端和 Chat UI 之间互转。附加能力：coordinator agent 拆任务、派 worker；Slack、Linear、GitHub 上的 bot 拿到 issue 后交付带测试的 PR；远程 Orca server、SSH 主机、云 VM；iOS/Android 手机端。

### 1.2 架构 [事实]

```
 Electron 渲染进程（React，140 万行）
     │ IPC / RPC（src/shared/rpc-contract，Zod，62 组）
 Electron 主进程 + backend（服务组合、运行时激活）
     │
 ├─ terminal daemon（src/main/daemon）：独立进程托管 PTY，UI 重启不中断
 ├─ agent-hooks：给约 40 个 CLI 装 hook → POST 到 loopback hook server
 │     └─ OSC 7501 Program Status Protocol：从 PTY 输出里解析状态，hook 缺席时兜底
 ├─ native-chat：发现并读取各 CLI 的 transcript 文件，流式投影成 chat 视图
 │     └─ 结构化连接：Claude stream-json / Claude Agent SDK / ACP（acp-dialects）
 ├─ orcad：无界面的 server / daemon（远程 Orca Server、账号、relay 接入）
 ├─ runtime/hosts：本机、SSH、WSL、临时 VM 等执行宿主
 └─ persistence：profile-state 快照 + SQLite 版本化缓存
 cloud/（单独的 workspace）：
   relay（director 分配 cell，cell 拼接手机和桌面各自发起的出站 WebSocket）
   push gateway（桌面用 X25519 密钥换会话，手机不持有凭据）
   connector-contract：Slack/Linear/GitHub 的托管服务（服务本体闭源）
```

### 1.3 实现要点 [事实]

- **终端优先**。每个 agent 跑在真实 PTY 里，用户看到的就是原生 CLI。状态有两条来源：
  - **Managed hooks**（按 agent 安装）：带 prompt、工具名和输入、assistant 回复、会话 ID、模型、子 agent。
  - **OSC 7501**：agent 自己往终端流里写状态（running / blocked(permission|question|auth) / done…）。规则是「hook 优先，OSC 兜底」，但 OSC 不带 prompt 和会话 ID，所以替代不了 hook。
- **native chat 不自己驱动 agent**，而是读 CLI 落盘的 transcript，再加上 Claude stream-json/SDK 和 ACP 连接。这样同一个会话才能在终端和 chat 之间切换。
- **daemon 端点所有权协议**写得非常硬核：socket 路径的发布和替换只允许 link → 证明对方已死 → rename，禁止任何清扫器。注释说旧方案在 7 轮评审里出了 23 个缺陷。
- 工程文化：**「测试是例外」**，靠实际运行来证明改动（CDP 截图、CLI），只给解析器、安全、持久化、并发不变量写测试。关键流程放在 golden E2E journeys 里。

### 1.4 优点 / 缺点 [判断]

- **优点**：覆盖面最广（约 40 个 CLI）；用户能保留原生终端体验；hook 加 OSC 的组合把新 agent 的接入成本压得很低；远程、SSH、手机、bot 一应俱全；relay 和 push 契约公开。
- **缺点**：
  - 体量失控：约 370 万行源码，测试只有约 20 万行。
  - 终端路线拿不到逐工具调用的门控，审批和 diff 的可信度取决于 hook 的质量。
  - 云端核心（connector 服务、部署配置）闭源，自托管拿不到完整体验。
  - 状态散落在 profile 快照、SQLite 缓存和各 CLI 的 transcript 文件里，审计和回放能力弱。
- **C3Code 可借鉴**：hook + OSC 7501 双通道状态采集；PTY daemon 独立；「终端 ⇄ chat」同一个会话两种视图；relay 只拼接不解析。

---

## 2. T3 Code（pingdotgg/t3code）——摘要

（详见 [t3code-research.md](t3code-research.md)）

- **架构** [事实]：环境（Node server）拥有一切，客户端只是遥控器。编排是事件溯源：Orchestrator 纯决策 → EventSink 单事务写入 events、投影、回执和 outbox → EffectWorker 执行副作用后回灌为命令。Provider 适配器声明能力，编排层不按 Provider 名字分支。Effect RPC over WebSocket（约 260 个方法）。checkpoint 用隐藏 Git ref 存。
- **Agent 接入**：只走结构化协议，包括 Claude Agent SDK、Codex app-server、ACP（含 Registry），以及若干原生 SDK。**没有终端 agent 模式**（终端只是工具面板）。
- **优点**：可靠性和一致性最好（崩溃恢复、幂等、线上数据预算）；三端共享 client-runtime；远程和权限模型最严谨。
- **缺点**：Effect 门槛高；127 万行；每接一个 agent 都要写重量级适配器（Claude 1.6 万行，Codex 1 万行）；不支持「用户自己在终端里跑的 CLI」。
- **C3Code 可借鉴**：编排骨架、能力声明、线上数据预算、scope 授权、隐藏 ref checkpoint。

---

## 3. Vibe Kanban（BloopAI/vibe-kanban）

### 3.1 定位 [事实]

「用看板规划、在 workspace 里让 agent 执行」：issue → workspace（分支 + 终端 + dev server）→ session。支持 10 多个 agent，内联 diff 评论、预览浏览器、PR。`npx vibe-kanban` 一条命令启动。

**2026-04-10 官方宣布停止商业运营**（Bloop 公司关闭，原因是免费用户为主，找不到商业模式）。项目转为社区维护；云端的 issue 和组织功能在 30 天后下线，回到纯本地架构。仓库至今仍有提交（最近 2026-11-15）。

### 3.2 架构 [事实]

```
 React（packages/local-web + web-core；remote-web 是云端前端）
     │ HTTP + WebSocket/SSE（JSON Patch 增量流）
 Rust server（Axum）── crates/services（容器、执行进程、审批、diff 流、PR 监控…）
     ├─ crates/executors：每个 agent 一个实现（enum_dispatch）
     │     spawn / spawn_follow_up(session_id, reset_to_message_id) / spawn_review
     │     normalize_logs：原始 stdout → NormalizedEntry（消息 / 工具 / 思考 / 错误 / NextAction）
     ├─ crates/db：SQLx + SQLite（编译期校验 SQL），约 60 个迁移
     ├─ crates/git、worktree-manager、workspace-manager
     ├─ crates/mcp：给 agent 用的 MCP server
     └─ relay-*（tunnel / WebRTC / ws）、remote（ElectricSQL + Postgres 云端，已下线）
 shared/types.ts：ts-rs 从 Rust 生成的 TS 类型
```

### 3.3 实现要点 [事实]

- **每次执行都新起一个 CLI 进程**（ExecutionProcess），续聊靠 agent 自己的 session resume，可以 `reset_to_message_id` 回退到某条消息。
- **日志规范化**：每个 executor 把自家的输出格式（Claude stream-json、Codex 等）转成统一的 `NormalizedEntry`，再以 JSON Patch 推给前端。原始日志也保留。
- 审批：`ExecutorApprovalService` 注入 executor（Claude 走控制协议，Codex 走 app-server）。
- Git：每个执行进程记录 before/after head commit，用于回滚和 diff。
- 分发：一个 npm 包里同时打包 Rust 二进制和前端，后来加了 Tauri 桌面壳。

### 3.4 优点 / 缺点 [判断]

- **优点**：模型最简单，最容易理解（任务 → 执行进程 → 日志）；Rust 加 SQLx 编译期校验很稳；ts-rs 让前后端类型一致；`npx` 零安装体验好。
- **缺点**：
  - 没有事件溯源或 outbox，崩溃恢复和幂等靠关系表的状态字段。
  - 每轮都重启 CLI，steer 和中途插话能力有限。
  - 核心场景「看板」把产品和团队协作绑在一起，而团队功能依赖云端。商业化失败后，这部分最先被砍。
- **C3Code 可借鉴**：「原始日志永久保存 + 规范化视图」（和可验证定位天然契合，原始证据不可变）；executor trait 的最小接口（spawn / follow_up / normalize）；`npx` 分发。**警示**：用户量不等于商业模式。

---

## 4. Happy（slopus/happy）

### 4.1 定位 [事实]

「随时随地用 Claude Code / Codex」：在终端里用 `happy` 代替 `claude` 启动。手机和 Web 端能看到同一个会话，并可以接管；内容端到端加密。最近从 Expo 改成了原生 iOS（Swift）和 Android（Kotlin），还有语音对话。

### 4.2 架构 [事实]

```
 手机（原生 iOS/Android）、Web
        │ HTTP + Socket.IO（数据都是客户端加密后的 base64 密文）
 happy-server（Fastify + Socket.IO + Postgres/Prisma + Redis + S3）
   服务端只存密文 blob，转发 RPC 和事件，看不到内容（另有一个 Rust 版 server）
        │
 happy-cli（在用户机器上运行）
   ├─ daemon：后台常驻，按需 spawn 会话，维护机器状态（~/.happy）
   ├─ 本地模式：真实 Claude TUI 进程 + SessionStart hook + 扫描 JSONL transcript（去重）
   ├─ 远程模式：Claude SDK 流 + 有序的出站队列（手机发消息时切换过来）
   └─ 统一会话协议（happy-wire）：envelope + turn-start / turn-end
 加密：旧版 NaCl（XSalsa20-Poly1305）/ 新版每个会话或机器一把 AES-256-GCM 数据密钥
```

### 4.3 实现要点 [事实]

- **「本地真实 CLI ⇄ 远程 SDK」双模式**：用户在电脑前就是原生 Claude 体验；手机一发消息，就切到 SDK 驱动。两条路径输出同一种会话协议 envelope，靠去重避免重复消息。
- **服务端是「盲中继」**：配对时交换密钥，服务端只存密文。这是它对隐私和信任的核心承诺。
- 他们自己写的竞品分析（`docs/competition/comparison-matrix.md`）结论是：OpenCode 是最好的协议参考（HTTP + SSE，消息 envelope + 带类型的 parts）；Codex app-server 是最好的后端协议参考（thread / turn / item 加显式的审批请求）；Superset（Paradev）是最好的编排层参考。

### 4.4 优点 / 缺点 [判断]

- **优点**：上手最简单（只是换一个启动命令）；端到端加密，信任模型清楚；手机体验投入最大（原生 App + 语音）。
- **缺点**：
  - 没有 workspace 和 checkout 这些一等概念（他们自己的 roadmap 也承认：缺 worktree 管理、文件预览、diff 查看器，正在「追 Conductor 的基础能力」）。
  - 服务端看不到内容，所以服务端没法做搜索、审计、跨设备的服务端逻辑，复杂功能都要压到客户端。
  - 依赖 CLI 落盘文件和 hook 识别本地会话，比较脆弱。
- **C3Code 可借鉴**：端到端加密的 relay 设计（如果以后做云 relay，「可验证 + 服务端看不到内容」是很强的信任叙事）；本地和远程两种模式输出同一种协议。

---

## 5. Paradev（ParadevAI/Paradev，原 superset-sh/superset）

### 5.1 定位 [事实]

「开源的 Codex App / Conductor 替代品」，agent 优先的开发平台。Electron 桌面 IDE、Next.js Web、Expo 手机；本机和云端 workspace 都能并行跑大量 agent。用 `paradev` CLI 自举（在 Paradev 的终端里，用它来开 workspace 和 agent）。

### 5.2 架构 [事实]

```
 apps/desktop（Electron）  apps/web（Next.js）  apps/mobile（Expo）  paradev CLI
        │ tRPC（只增不改的兼容规则 + MIN_HOST_SERVICE_VERSION）
 packages/host-service（每台机器一个宿主进程：Hono + tRPC + better-sqlite3/Drizzle + node-pty）
   ├─ pty-daemon：终端托管
   ├─ 终端 agent：真实 PTY + git worktree；不解析 agent 输出，靠 hook 观察生命周期
   ├─ chat 会话（另一个命名空间）：packages/chat-runtime
   │     Claude Agent SDK；journal（含 epoch 和滞留事件处理）→ projection → replay；checkpoints
   ├─ agent-harness：ACP 接入 + Temporal workflow
   └─ 插件：plugin.json + skills，不带代码，工具经 API 的 /mcp/plugins/... 代理
 云端：apps/api（tRPC）、relay（Hono，host 隧道）、realtime、agent-worker（Temporal）、
       packages/db（Postgres + Drizzle，Electric/PGlite 同步到本地）、sandbox（云 workspace 镜像）
```

### 5.3 实现要点 [事实]

- **终端 agent 和 chat 会话明确分开**：`agents` 和 `terminals` 管终端 agent，`sessions` 管 chat。两者能力不同，互不冒充。
- **宿主兼容性写成规则**：host-service 的 tRPC 路由会被版本不同的桌面、CLI、手机调用，所以变更必须只增不改；客户端调用新过程前，要先判断宿主有没有这个过程。文档里记了一次教训：#6658 改了传输层但没有提高 `MIN_HOST_SERVICE_VERSION`，结果 1.24.0 访问旧宿主时每个请求都返回 405。
- 云端：Temporal 跑持久化的 agent 工作流；Electric 把云端数据同步到本地；云数据库里的命令队列可以让 CLI 远程控制桌面。
- 迭代速度：Happy 的竞品分析里写，他们当时 3 个人 5 个月提交了 2100 多次。

### 5.4 优点 / 缺点 [判断]

- **优点**：包边界最清楚（host-service、pty-daemon、chat-runtime、agent-harness 分开）；兼容性规则成熟；本机和云端 workspace 统一；agent 自己就能通过 CLI 开 workspace 和派活（狗粮测试做得好）。
- **缺点**：
  - 技术栈很重：Electron、Next.js、Expo、Hono、tRPC、Drizzle、SQLite、Postgres、Electric、Temporal 同时在用。
  - 终端 agent 不解析输出，门控完全交给各 agent 自己的权限模型。
  - 云端部分（Temporal、sandbox、计费）复杂，自托管成本高。
- **C3Code 可借鉴**：host-service 和 pty-daemon 的拆分；「终端 agent / chat 会话」双命名空间；tRPC 只增不改 + 最低宿主版本的规则（在 Effect Schema 契约上同样适用）；chat-runtime 的 journal → projection → replay 结构（和 T3 的事件溯源同源，但更轻）。

---

## 6. 横向对比

### 6.1 Agent 接入方式

| 方式 | 谁在用 | 拿到什么 | 门控强度（Viden 口径） |
| --- | --- | --- | --- |
| 结构化 SDK / app-server / ACP，长连接会话 | T3、Paradev chat、Orca native chat、Happy 远程模式 | 流式消息、工具卡片、审批请求、可中断和 steer | full / cooperative |
| 每轮新起 CLI 进程 + 规范化日志 | Vibe Kanban | 消息和工具日志、session resume | cooperative（审批走控制协议） |
| 真实 PTY + hook / OSC 状态 | Orca、Paradev 终端 agent、Happy 本地模式 | 原生终端体验，状态和部分元数据 | containment |
| 读 CLI 落盘的 transcript | Orca native chat、Happy 本地模式 | 历史回放、会话发现 | 只读 |

### 6.2 状态与可审计性

| 项目 | 权威状态 | 能否回放 | 是否适合「可验证」 |
| --- | --- | --- | --- |
| T3 | SQLite 事件 + 投影（单事务） | 有界回放窗口 | 好：事件是事实，但历史有截断 |
| Paradev chat | journal → projection | 可以 replay | 好 |
| Vibe Kanban | 关系表 + 原始日志 | 可以重放原始日志 | 中：原始证据完整，但状态机不严格 |
| Happy | 加密消息流 | 客户端回放 | 中：服务端无法审计 |
| Orca | 快照 + 缓存 + 各 CLI 文件 | 弱 | 差 |

### 6.3 远程与多端

| 项目 | 方式 | 数据是否经过厂商服务器 |
| --- | --- | --- |
| T3 | 直连 / Tailscale / SSH / 隧道（relay 只发凭据） | 否（隧道只转发流量） |
| Orca | 云 relay 拼接出站 WebSocket | 经过 relay（拼接转发） |
| Vibe Kanban | 云端配对 + relay / WebRTC | 部分经过（已下线） |
| Happy | 加密中继服务器 | 经过，但端到端加密 |
| Paradev | relay + 云 API / Electric 同步 | 经过云端 |

---

## 7. 对 C3Code 的落地建议（TS + Effect，可验证定位）[判断]

1. **采用双模 lane**：结构化 lane（Claude Agent SDK、Codex app-server、ACP）是主力，提供逐调用审批和完整证据；终端 lane（PTY + hook + OSC 7501）覆盖其余 CLI，标为 containment，强制 worktree 加退出时的 diff 门。UI 上常显门控强度徽标。这是五家都没有做完整的组合。
2. **进程拆分**：`c3d` 宿主（每台机器一个，负责编排、Git、存储）和 `pty-daemon`（托管终端）分开，Web 和桌面只是客户端。
3. **状态**：SQLite 事件表 + 投影 + outbox（T3 和 Paradev chat-runtime 的做法），**原始日志和证据永久保存、不可变**（Vibe 的做法），这样「可验证」才有底层支撑。
4. **契约**：Effect Schema 单独成包；规则是只增不改、新字段 optional，加上宿主最低版本和能力协商（Paradev + T3）。命令要严格解码，证据先保存原文再解码，详见 [c3code-approach.md](c3code-approach.md) 第 3.2 节。
5. **远程路线**：先做局域网和 Tailscale 配对（T3 的做法）。云 relay 留到后期；如果做，采用「relay 只拼接 + 端到端加密」（Orca + Happy），和可验证、可信任的定位一致。
6. **范围纪律**：不做看板和团队云功能（Vibe 的教训），不做 bot、云 VM、Temporal（Orca 和 Paradev 的重资产），早期只把「做完的活能被证明」这一条做到最好。
7. **可持续性**：早想清楚。可能的方向是团队版的审计、合规报告、verifier 策略，不卖 token。这条需要你判断。

---

## 资料来源

- 仓库（2026-11-27 快照）：[stablyai/orca](https://github.com/stablyai/orca)、[pingdotgg/t3code](https://github.com/pingdotgg/t3code)、[BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban)、[slopus/happy](https://github.com/slopus/happy)、[ParadevAI/Paradev](https://github.com/ParadevAI/Paradev)
- 仓库内文档：Orca `AGENTS.md`、`src/main/daemon/AGENTS.md`、`src/main/agent-hooks/README.md`、`cloud/README.md`；Vibe Kanban `AGENTS.md`、`docs/remote-access.mdx`；Happy `docs/cli-architecture.md`、`docs/backend-architecture.md`、`docs/encryption.md`、`docs/session-protocol-claude.md`、`docs/competition/comparison-matrix.md`、`docs/roadmap.md`；Paradev `AGENTS.md`、`packages/host-service/README.md`、`packages/sandbox/README.md`
- [Vibe Kanban 停运公告「Goodbye bloop」](https://www.vibekanban.com/blog/shutdown)（2026-04-10）
- [OSC 7501 Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status)（Orca 文档引用）
