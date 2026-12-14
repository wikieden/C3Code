# 竞品工作机制清单：Orca 与 T3 Code 的实现对比

> 日期：2026-11-27。配套文档：[competitor-architecture.md](competitor-architecture.md)（七家架构）、[t3code-research.md](t3code-research.md)（T3 深度调研）。
> 资料来源：Orca 的用户文档（`docs/site/content/docs/`，63 篇）和源码（`src/main/*`、`skill-guides/orchestration.md`）；T3 的 `docs/internals/`、`docs/user/` 和源码。只读阅读，没有运行。
> 标注：**[事实]** 来自文档或代码；**[判断]** 是我的分析。每节最后一行是 C3Code 的取舍。

---

## 0. 总览

| # | 机制 | Orca 的路线 | T3 Code 的路线 |
| --- | --- | --- | --- |
| 1 | Agent 接入形态 | 终端为主，chat 为辅，两者可以互转 | 只有结构化会话 |
| 2 | 状态采集 | hook + OSC 7501 + 终端标题 | 适配器事件（协议信号） |
| 3 | 审批与权限 | agent 自己的 TUI 弹审批；Claude 的 PermissionRequest hook 让 Orca 能远程应答 | 运行时请求卡片；只开放 Provider 原生支持的模式 |
| 4 | 持久化与重启 | daemon 托管 PTY，App 退出后 agent 继续运行 | 事件溯源 + 投影；launcher 两阶段升级；重启续跑 |
| 5 | 资源回收 | 休眠空闲 agent，回来时用 `--resume` 恢复 | 空闲压缩、卸载线程、后台活动节流 |
| 6 | Workspace 生命周期 | `orca.yaml`：setup/archive、共享目录、复制 ignored 文件 | `t3.json`：脚本、worktree 默认值；命令需人批准原文 |
| 7 | Diff、回滚、归因 | 对比起点 ref；AI 行归因；没有快照回滚 | 每 turn 一个隐藏 ref checkpoint，可回滚 |
| 8 | Git/PR/Issue | GitHub、GitLab、Linear、Jira；AI commit 配方 | 8 种托管平台 + Linear；PR watch 唤醒；push hook 审批 |
| 9 | 多 agent 编排 | `orca orchestration` CLI：Run、Task、Dispatch、信箱、决策门 | MCP：`delegate_task`、`task_status`、`task_cancel` |
| 10 | 上下文交接 | 复制 transcript，在 chat 和终端之间续接 | 按预算转交历史，省略部分可按需查回 |
| 11 | 账号与用量 | 账号热切换（每个账号独立 home）；按 Provider 轮询用量 | Provider 实例隔离凭据；用量页汇总多环境额度 |
| 12 | 远程执行 | 本机、SSH、Remote Orca Server、云 VM | 环境模型：直连、Tailscale、SSH、T3 Connect、peer link |
| 13 | 手机与通知 | 手机伴侣 App + relay 拼接；push gateway | 原生 App；推送、Live Activities、小组件 |
| 14 | 自动化 | automations（定时、预检）+ bots（Slack/Linear/GitHub） | 定时任务、webhook、持久化 workflow |
| 15 | Agent 反向控制宿主 | `orca` CLI + skills，agent 在终端里调用 | 每个线程注入一个带认证的 MCP server |
| 16 | 工作区工具 | 终端、浏览器（design mode）、编辑器、模拟器、computer use | 终端、预览浏览器、设备、SnapShots、HTML 渲染 |
| 17 | 版本兼容与升级 | 宿主声明能力（如 `terminal.program-status.v1`） | 前向兼容 Schema、能力协商、launcher 回滚 |

**[判断] 一句话**：Orca 是「把 agent 的原生 CLI 包得足够好」，覆盖面广、贴近用户习惯，但可信度取决于 hook 质量；T3 是「把 agent 变成结构化的状态机」，一致性和恢复能力强，但每个 agent 都要写重量级适配器，而且不支持 CLI 原生形态。C3Code 的「可验证」定位需要 T3 的结构化底座，同时用 Orca 的 hook 方案低成本覆盖长尾 agent。

---

## 1. Agent 接入形态

- **Orca** [事实]：
  - 大多数 agent 跑在真实 PTY 里。新装默认用终端；可以在 Settings → Agents 里按 agent 选「Chat」或「CLI」。
  - 「结构化 chat」直接和 agent 通信（Claude stream-json / Agent SDK、ACP），不经过终端。
  - 「终端背后的 chat」是对终端里正在运行的 agent 的 transcript 视图，切换视图不会新建会话。
  - 两种形态可以互转：「Continue in chat / terminal」会把会话复制一份到新 tab，原会话保持不变。
- **T3** [事实]：只有结构化会话（`ProviderAdapterV2`：`startTurn / steerTurn / interruptTurn / respondToRuntimeRequest …`）。终端只是独立的工具面板，不承载 agent。
- **C3Code** [判断]：双模 lane。结构化 lane 是主力（证据完整、可以逐调用门控）；终端 lane 用来兜底，标为 `containment`。保留 Orca 式的「复制续接」：互转时生成新会话，原会话的证据不被修改。

## 2. 状态采集（working / blocked / done）

- **Orca** [事实]：
  - 两个通道：
    - **managed hooks**：给每个 CLI 装 hook，POST 到 loopback hook server，带 prompt、工具和输入、回复、会话 ID、模型、子 agent。
    - **OSC 7501**：agent 自己往终端流里写状态。
  - 规则是「hook 优先，OSC 兜底」：hook 沉默 2 分钟并且程序已离开原状态时，由 OSC 接管。
  - 再往下的兜底是终端标题和空闲检测（`terminal wait --for tui-idle`），working → idle 时触发「agent 完成」通知。
  - 文档里有一张支持矩阵，逐个实测了 Claude、Codex、Grok、pi、Kimi 等 agent 的 OSC 7501 支持情况。
- **T3** [事实]：
  - 状态来自适配器事件：`provider_turn.updated`、`runtime_request.updated`、`turn.terminal` 等。
  - 启动阶段的 `startupPhase` 只能来自协议里的真实信号，禁止用定时器推测。
  - 线程是否 settle 由服务端决定，客户端只渲染持久化的结果。
- **C3Code** [判断]：结构化 lane 用 T3 的做法；终端 lane 采用 Orca 的 hook + OSC 7501 方案，状态来源（hook、OSC、标题）作为证据的一部分记录下来，UI 标注「状态是推断出来的」。

## 3. 审批与权限

- **Orca** [事实]：
  - 终端 agent 的审批在它自己的 TUI 里弹出。用户可以在桌面或手机上直接输入（手机支持 `yes`、`continue` 等快捷回复）。
  - 对 Claude，Orca 安装了 **PermissionRequest hook**（`src/main/claude/hooks/`），可以在 Orca 里应答；也支持 async 形式，这时只观察，不等待结果。
  - 编排模式下，worker 卡在权限提示时，coordinator 会收到一个点名该提示的升级通知。只有人能 Allow；coordinator 默认只能 `deny --reason`，用户开启「Let coordinators approve worker permission prompts」之后 coordinator 也能 approve，以先回答的为准。
  - 结构化 chat 里，AskUserQuestion 渲染成卡片。
- **T3** [事实]：
  - 审批是运行时请求（`runtimeRequests`），会持久化，以卡片形式出现，子 agent 的审批冒泡到父线程。
  - 权限模式有 Supervised、Auto-accept edits、Auto、Full access，但**只开放 Provider 原生支持的模式，绝不靠自动应答来模拟**。
  - 低于 Full access 时，push 前要人按 hook 内容的摘要审批，每次都问。
- **C3Code** [判断]：审批是一等事件，「谁、何时、根据什么、批准了什么」全部进入证据。终端 lane 用 hook 拦截能拦截的部分（Claude PermissionRequest 这类），拦不住的就标 `containment`，在退出时走 diff 门。coordinator 默认只能 deny（Orca 的默认值很好）。

## 4. 持久化、恢复与重启

- **Orca** [事实]：
  - **daemon 托管 PTY**。Cmd-Q、自动更新重启、App 崩溃时 agent 都继续运行，下次启动时热重连，并恢复 worktree、分屏、scrollback 和焦点。
  - 主机重启后 agent 进程就没了，但布局和最后保存的 scrollback 会恢复。「Quit Completely」会显式停掉所有会话。
  - daemon socket 的所有权协议很严格：link → 证明对方已死 → rename，禁止任何清扫器。
  - 状态持久化用 profile-state 快照和 SQLite 缓存。
- **T3** [事实]：
  - 线程是持久化的领域对象：事件、投影、回执和 outbox 在同一个事务里写入。
  - 恢复时，绑定在已丢失进程上的副作用会被标记为退役，而不是重放。重启续跑的意图进 outbox，每个 turn 的崩溃续跑次数有上限；已归档、已停止、在等审批的 turn 不会自动续跑。
  - 升级走 launcher 两阶段：先给 SQLite 拍快照 → 新版本试运行 → 提交；失败就回滚。
- **C3Code** [判断]：编排状态用 T3 的方式（事务性的事件 + outbox）；PTY 用 Orca 的方式（独立 daemon，UI 重启不中断终端）。两者分开进程。

## 5. 资源回收

- **Orca** [事实]：Agent hibernation（实验性，默认关闭）同时满足下面所有条件时才休眠，休眠的单位是一个 pane：
  - agent 处于 done；tab 不可见；完成后没有收到按键；空闲时间超过设定值（默认 30 分钟）。
  - 没有手机在驱动它；没有未结束的 Dispatch；没有挂着的子 agent。
  - 是支持 resume 的 agent。

  回到这个 tab 时，自动用 `claude --resume <id>`、`codex resume <id>` 等命令恢复。
- **T3** [事实]：
  - `IdleCompaction`（空闲时压缩）、`unloadThread`（卸载原生会话，可选同时在 Provider 侧归档）。
  - 「后台活动与电源」设置控制后台检查的频率，并能防止机器休眠。
  - 有后台工作未结束时不回收。
- **C3Code** [判断]：早期不做休眠，只保留「后台工作未结束时不回收」这条规则。等并行规模上来之后，采用 Orca 那套多条件判断。

## 6. Workspace / Worktree 生命周期与项目配置

- **Orca** [事实]：
  - 一个功能或 bug 对应一个 worktree，在后台创建。可以选起点（start-from）；可以从 GitHub、Linear、GitLab 的条目创建；可以选在哪台机器上跑（Run on）。
  - `orca.yaml` 声明 setup 和 archive 命令、终端默认值，以及 gitignored 路径的处理方式：共享（软链）还是复制。
  - 支持普通文件夹 workspace，不假设一定是 git worktree。
  - **Workspace Board**（2026-12-10 补）：按 worktree 分阶段的看板，默认 Todo、In progress、In review、Done 四列，列可以自定义；由人拖动或 agent 用 `orca worktree set --workspace-status` 更新，可以同步到关联的 Linear issue。没有找到按测试或完成情况自动改阶段的代码。C3Code 的取舍见 [next-versions-plan.md](next-versions-plan.md) 3.1。
- **T3** [事实]：
  - 线程可以选「New worktree」；共用 checkout 的线程运行时禁止切分支。
  - `t3.json` 里写项目动作：setup、dev、test、cleanup，以及 `runOnWorktreeCreate`、`stopOnSettle`。
  - **布局命令必须由人批准原文**，每次执行前都会重新检查批准记录、managed policy 和调用者的权限模式（`TaskFolders` 是唯一执行入口）。
- **C3Code** [判断]：采用 T3 的「命令需人批准原文」安全模型，加上 Orca 的「共享 / 复制 ignored 文件」实用配置。批准记录本身也作为证据。

## 7. Diff、审阅、回滚与归因

- **Orca** [事实]：
  - diff 默认对比 worktree 的起点 ref，也可以切换到任意 commit 或分支。
  - 先批量写好行内评论再一起发给 agent；支持回复、resolve、重新评审。
  - **AI 行归因**：agent 通过工具写文件时，Orca 记录修改的行范围，diff 的行号栏里标出 AI 写的行；人改过的行会翻转回人类。只在本地生效，不进 git，可以导出。
  - 没有 turn 级别的快照回滚。Orca 的 worktree「checkpoint」其实是 agent 用 CLI 写的状态备注（`orca worktree set --comment`）。
- **T3** [事实]：
  - turn diff、整条线程的 diff、分支对比、commit 视图；行内评论发给 agent。
  - **每个 turn 用隐藏 Git ref 存一个 checkpoint**，可以回滚；如果 Provider 不能回滚对话，在动文件之前就拒绝。
  - 没有发现 AI 行归因功能。
- **C3Code** [判断]：两者都要，并且都是「可验证」的核心。T3 的 checkpoint 用于回滚和对比；Orca 的归因用于审阅时聚焦。归因数据进证据，合并时可以选择写进 commit trailer 或 git notes。**已确认（2026-11-27）纳入差异化，M11 交付**，设计见 [c3code-approach.md](c3code-approach.md) 第 3.2 节。

## 8. Git / PR / Issue 集成

- **Orca** [事实]：GitHub（review、issue、Actions）、GitLab、Linear、Jira；commit、push、开 hosted review；每个仓库可以配置 AI 动作配方；amend；手机上也能 stage 和 commit。
- **T3** [事实]：GitHub、GitLab、Forgejo、Bitbucket、Azure DevOps 等 8 种平台加 Linear；PR watch 在 CI 变化时唤醒线程；GitHub stacks；多仓库项目；push hook 审批（见第 3 节）。
- **C3Code** [判断]：M9 只做 GitHub。PR 描述里自动附上证据摘要（测试命令和结果、verifier 结论、AI 行比例）。这是对外展示「可验证」的出口。

## 9. 多 agent 编排

（详见 [c3code-approach.md](c3code-approach.md) 第 3.6 节）

- **Orca** [事实]：
  - `orca orchestration` CLI，对象有 Run（命名空间和收件箱）、Task（spec、依赖、状态）、Dispatch（一次执行尝试，`worker_done` 以它为准）、Message（status、worker_done、escalation、question、heartbeat…）、Decision gate。
  - worker 必须恰好发一次 `worker_done --outcome succeeded|failed`，并带上 taskId 和 dispatchId，防止过期的重试完成了错误的 dispatch。
  - 「完成但结果不好」也算 succeeded，问题写在正文里。
  - 事件驱动唤醒，禁止轮询；同时最多启动约 4 个 worker。
  - 支持 federated workers（在其他机器上执行，`--on`）。
- **T3** [事实]：
  - 通过 MCP 的 `delegate_task`：子 agent 只拿 `task`，不带父线程历史；可选 worktree 隔离、换模型、换机器。
  - `task_status` 返回 `workState`（working / waiting_for_children / result_available）和摘要；完成时唤醒父线程。
  - 子 agent 的权限不超过父线程；父线程 Stop 时一并停止子任务。
- **C3Code** [判断]：对象模型参考 Orca（Run、Task、Dispatch、信箱、门），入口参考 T3（MCP 工具，并配一个同等能力的 CLI），再加上证据和 verifier 这一层。

## 10. 上下文交接与会话互转

- **Orca** [事实]：会话历史面板能浏览和恢复 Claude、Codex、Cursor 等 agent 的历史会话（读取各 CLI 落盘的 transcript）。「Resume in New Chat / Terminal」会复制一份会话，原会话保持不变。如果终端 agent 还持有这个会话，会先要求停止它。
- **T3** [事实]：portable handoff。切换 Provider、fork、重启续跑时按预算转交历史（默认约 16k token），优先保留原始需求、最近几轮和命令结果；推理过程、原始工具状态和附件不复制；省略的部分留下引用，agent 可以用线程读取工具查回。
- **C3Code** [判断]：采用 T3 的预算化交接；每次交接生成一个 ContextBundle 存为证据，记录转交了什么、省略了什么。

## 11. 账号与用量

- **Orca** [事实]：
  - Claude 和 Codex 支持多账号**热切换**：每个账号有独立的 home 目录；新会话用当前选中的账号；正在运行的终端会话保持原账号，chat 在下一条消息时切换。
  - 会同步用户真实的 `~/.codex/config.toml` 到各账号的 home。
  - 用量：调用各 Provider 的用量接口（例如 Claude OAuth usage，大约每 15 分钟一次，可以关闭），关闭后改用 Claude 状态栏数据；用量超过 80% 时警告；统计页按价格表估算成本。
- **T3** [事实]：Provider **实例**：同一个 driver 可以配多个实例，凭据、会话、模型目录都按实例隔离，并且会剥离实例没有配置的环境变量凭据。用量页汇总 token、缓存命中、估算成本和多环境的订阅额度（支持 CLIProxyAPI、自定义 HTTP 额度源）；遇到限额归类为 `usage_limit`，可以到点自动续跑。
- **C3Code** [判断]：M1 采用 T3 的 Provider 实例模型（隔离凭据）；用量在 M11 和预算硬停一起做。终端 lane 的成本盲区要显式标出来（Viden 的教训）。

## 12. 远程执行与连接

- **Orca** [事实]：
  - 四种算力：本机桌面、SSH 目标（主机密钥校验、Kerberos、App 关闭后会话保持）、Remote Orca Server（推荐两台都装桌面版 + Tailscale；也可以用 `orca serve`；目前是 beta）、每个 workspace 一台云 VM。
  - 账号和 CLI 登录属于跑 agent 的那台机器。
- **T3** [事实]：
  - 环境（Environment）模型：执行只发生在拥有工作区的那台机器。
  - 连接方式：直连、Tailscale、桌面管理的 SSH、T3 Connect 隧道（relay 不在数据路径上）、peer link（环境之间互联，权限只能收窄）。
  - 每个 RPC 都检查 scope；支持 DPoP 和短期 ticket。
- **C3Code** [判断]：采用 T3 的环境模型和 scope 授权。M10 只做局域网和 Tailscale 配对。SSH 和云 VM 往后放。

## 13. 手机与通知

- **Orca** [事实]：
  - 手机是「遥控器」，不是编辑器：看状态和 scrollback、发短回复和附件、语音、Quick Commands、源码控制、切换账号、新建 workspace。
  - 配对：桌面生成配对码（手机端 10 分钟内有效），可以走 relay（需要登录）或局域网。
  - relay 只负责拼接两端的出站 WebSocket；push gateway 用桌面的 X25519 密钥认证，手机本身不持有凭据。
  - 移动端 Web UI 资源由桌面经过认证的连接下发，用清单哈希校验。
- **T3** [事实]：原生 iOS/Android；推送、Live Activities、小组件；托管 Web 的配对密钥放在 URL fragment 里，不会发到托管域名。
- **C3Code** [判断]：M10 做一个移动适配的 Web（PWA），覆盖「看状态、审批、看证据摘要」三件事；原生 App 和 push 往后放。

## 14. 自动化

- **Orca** [事实]：
  - automations：定时运行，运行前先做预检；可以选在哪台机器上跑；错过时间后有宽限期；可以复用已有会话；先审阅再启用；可以按需运行。
  - bots：在 Slack、Linear、GitHub 上接单并交付 PR，依赖闭源的托管 connector 服务。
- **T3** [事实]：
  - 定时任务：一条 prompt，按定时或 webhook 触发。
  - Workflows（Labs）：持久化的 TypeScript 脚本，包括步骤 checkpoint、人工 ask、触发器、并发限制；配套 CLI。
- **C3Code** [判断]：早期不做。以后做的话，按 Viden 的 loop 就绪度 L0–L3 分级放行：新 loop 必须从只出报告的低档起步。

## 15. Agent 反向控制宿主

- **Orca** [事实]：agent 在终端里调用 `orca` CLI，配合 skills（`orca-cli`、`orchestration`）告诉 agent 怎么用。skill 本身只是一个桩，会从当前二进制加载与版本匹配的指南（`orca skills get orchestration`），避免指南和程序版本不一致。
- **T3** [事实]：每个线程注入一个带认证的 MCP server，提供编排、PR、Issue、预览浏览器、设备、定时任务等工具。每个工具都静态声明访问级别（`McpToolAccess.ts`）。MCP server 不可达时 turn 仍能继续。
- **C3Code** [判断]：两者都做，并且共用同一个服务方法：MCP 面向结构化 lane，CLI 面向终端 lane。借鉴 Orca 的「skill 从二进制加载匹配版本的指南」。

## 16. 工作区工具

- **Orca** [事实]：终端（Ghostty / Warp 主题导入、OSC 52 剪贴板）、浏览器（profiles、design mode）、Monaco 编辑器和各种查看器、Android/iOS 模拟器、computer use。
- **T3** [事实]：终端（node-pty + libghostty-vt）、预览浏览器（元素拾取、标注、录屏，agent 可以操控）、Devices、SnapShots、HTML 和 MCP Apps 内联渲染。
- **C3Code** [判断]：早期只做 diff 和文件查看，终端放在 v0.7。预览浏览器排在 v1.0 之后；如果做，agent 的截图和操作记录可以作为 UI 改动的证据。

## 17. 版本兼容与升级

- **Orca** [事实]：宿主声明能力（例如只有宿主声明了 `terminal.program-status.v1`，客户端才会代它应答 OSC 7501 探测）；老版本的宿主或服务端不支持某个动作时，UI 降级并提示升级。
- **T3** [事实]：契约用前向兼容的 Schema；客户端和服务端版本独立，靠能力协商；launcher 负责升级回滚（见第 4 节）。
- **C3Code** [判断]：Effect Schema 契约只增不改；宿主声明能力 + 最低宿主版本（Paradev 的规则）。命令严格解码，证据先保存原文再解码，不能直接用 T3 的 `ForwardCompatibleUnion` 保存证据（见 [c3code-approach.md](c3code-approach.md) 第 3.2 节）。

---

## 18. 其他三家独有、值得注意的机制 [事实]

| 项目 | 机制 | 要点 |
| --- | --- | --- |
| Vibe Kanban | 每次运行一个进程 + 规范化日志 | 原始 stdout 永久保存；按 executor 规范化成统一条目，用 JSON Patch 推给 UI；每个执行进程记录 before/after head commit |
| Vibe Kanban | 看板驱动 | issue → workspace → session；agent 通过 MCP 自己创建和关联 issue |
| Happy | 本地 ⇄ 远程模式切换 | 用户在电脑前时用原生 Claude TUI（扫描 JSONL）；手机一发消息就切到 SDK 驱动；两条路径输出同一种协议 envelope |
| Happy | 端到端加密的盲中继 | 客户端加密（AES-256-GCM 数据密钥 / NaCl），服务端只存密文 |
| Paradev | 终端 agent 与 chat 会话分命名空间 | `agents` / `terminals` 和 `sessions` 不混用，能力不同、互不冒充 |
| Paradev | 宿主兼容规则 | tRPC 只增不改 + `MIN_HOST_SERVICE_VERSION`；客户端调用新过程前必须判断宿主有没有这个过程 |
| Paradev | 云 workspace | Temporal 持久化工作流 + sandbox 镜像；插件不带代码，工具经 API 的 MCP 代理提供 |

---

## 19. C3Code 的机制选型汇总 [判断]

| 机制 | 来源 | 里程碑 |
| --- | --- | --- |
| 结构化 lane（Claude、Codex）+ 适配器事件 | T3 | M1 |
| 事务性的事件 + outbox；重启后由用户确认是否继续 | T3 + 自研 | M1（v0.1）。自动续跑到 v1.0 后再考虑 |
| Provider 实例隔离凭据 | T3 | M1 |
| PTY daemon 独立进程 | Orca | M11-4（v0.7） |
| 审批作为一等事件并进入证据 | T3 + 自研 | M1 记录审批，M9 加入证据 |
| 本机安全（loopback、登录、Host 和 Origin 检查） | 自研 | M1（v0.1） |
| 独立 worktree、查看改动、合并和冲突处理 | T3 + Orca | M1（v0.1） |
| 项目命令需人批准原文 + ignored 文件共享或复制 | T3 + Orca | M9（v0.2） |
| turn checkpoint（隐藏 ref）+ AI 行归因 | T3 + Orca | checkpoint 在 M9（v0.2）；归因在 M11-2（v0.5），基于 hook 的归因在 M11-4（v0.7） |
| 行内评论 | T3 + Orca | M9（v0.2） |
| GitHub PR + 证据摘要 | 自研 | PR 在 M9（v0.2），证据摘要在 M11-1（v0.4） |
| 只读的 GitHub CI 状态 | T3 + Orca | M11-1（v0.4） |
| 环境模型 + scope 授权 + 局域网/Tailscale 配对 + PWA | T3 | M10 |
| 通用 ACP lane（Grok Build、Cursor、OpenCode 和 DeepSeek Harness；cooperative，worktree + 退出时的 diff 门） | T3 + Viden | M11-2（v0.5）；DeepSeek Harness 和 Antigravity 提前到 v0.1 的 M4（2026-12-03） |
| Grok Bot 作为外部 MCP 客户端（OAuth、默认只读、不能批准或合并） | T3 + 自研 | M11-3（v0.6） |
| 终端 lane（hook + OSC 7501，containment） | Orca | M11-4（v0.7） |
| 单层委派、基础任务合同、团队消息和新会话审阅 | Orca + T3 | M1（v0.1） |
| 团队条、待处理事项、决定记录、排队或立即发送 | Orca + T3 | M1（v0.1） |
| 对外 MCP 和 CLI、完整的 ContextBundle | Orca + T3 + Viden | M11-3（v0.6）；任务依赖图在 v1.0 之后 |
| 证据、verifier、MergeGate | Viden + 自研 | 基础证据在 M9（v0.2），其余在 M11-1（v0.4） |
| 按 token 和费用停止 | Viden + 自研 | M11-3（v0.6）；v0.1 只有固定限制，不能保证费用上限 |
| 休眠、自动化、云 relay、原生 App | Orca / T3 / Happy | v1.0 之后 |
