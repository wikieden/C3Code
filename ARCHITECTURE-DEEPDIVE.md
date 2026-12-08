# T3 Code 和 Orca 架构深挖

> 日期：2026-12-08。你的要求：「architecture deepdive 继续深挖，然后把 t3code 和 orca 看明白，要挖细节」。
> 读的版本：**T3 Code** `pingdotgg/t3code` main `c2c02575`（2026-12-08，浅克隆，只读，没有安装和运行）；**Orca** `stablyai/orca` main `519f4982`（2026-12-08，同样只读）。两个都是 MIT。
> 文件路径都是相对各自仓库的。行数只算产品代码（不含测试、testkit、fixture、生成的代码和 T3 的 `.repos/`）。
> 这份文档只是调研，**没有改 C3Code 的代码**。对 [ARCHITECTURE-PLAN.md](ARCHITECTURE-PLAN.md) 的修改建议在第 9 节，已全部采纳（2026-12-08）。

## 0. 结论

| | T3 Code | Orca |
| --- | --- | --- |
| 规模 | 约 137 万行：server 38 万、web 41 万、mobile 19 万、desktop 5 万、packages 34 万 | 约 377 万行：renderer 150 万、main 173 万、shared 44 万、cli 7 万 |
| 核心思想 | **把 agent 变成结构化的状态机**：server 拥有一切，每个动作是命令 → 事件 → 副作用 | **把 agent 的原生 CLI 包好**：agent 在真实终端里，Orca 从外面观察（hook、OSC 7501、transcript）和投递（往终端里输入） |
| 最硬的部分 | 编排核心：一个事务写事件、投影、回执、outbox；条件写入防止迟到的事件覆盖新状态 | 终端 daemon：socket 端点所有权协议；hook 与 OSC 7501 的优先规则 |
| 一份记录吗 | 是：SQLite 投影是权威数据，事件保留一个回放窗口 | 否：编排库（约 85 张可变状态表）、profile 快照、各 CLI 的 transcript 文件 |
| 规则怎样执行 | 文档 + 36 条自定义 oxlint 规则 + `no-restricted-imports` 包边界 + knip + 3 个 AI 审查 agent | 文档（AGENTS.md）+「测试是例外」，关键流程放在 golden E2E journeys |

C3Code 的分层设计（L1、L2 照 T3，L4 终端运行和 L5 hook/命令端点照 Orca）方向是对的；深挖后有 7 处要补，见第 9 节。

## 1. 进程和边界

### 1.1 T3 Code

- **执行只在拥有工作区的环境（server）里发生**（`docs/internals/01_architecture.md`）。Web、桌面、手机只是遥控器；远程客户端不能用自己的文件系统、凭据或机器状态顶替环境的。
- **桌面 app 把 server 当子进程启动**：用 Electron 自带的 Node（`ELECTRON_RUN_AS_NODE=1`，`apps/desktop/src/backend/DesktopBackendConfiguration.ts`），退出时先 SIGTERM，宽限期后 SIGKILL（`DesktopBackendManager.ts`）。会崩溃或卡住的原生能力（无障碍、截图）都放在单独的子进程里，带超时，不在主进程启动路径上加载。
- **终端只是工具面板**：`apps/server/src/terminal/NodePtyAdapter.ts`，agent 不在里面运行。

### 1.2 Orca

- **Electron 主进程 + backend**（`src/main/backend/service-composition.ts`、`core-runtime.ts`）负责组装服务。
- **终端 daemon 是独立进程**（`src/main/daemon/`，约 5.9 万行），持有所有 PTY；UI 重启不影响 agent。
- **orcad**：无界面的 server（远程 Orca Server、配对）；**cloud/**：relay 和 push gateway，独立的 workspace。
- **渲染进程 ↔ 主进程**：`src/shared/rpc-contract/`（65 个文件，Zod）。

### 1.3 对 C3Code

C3Code 桌面 app 现在从用户的 checkout 启动 server，和 T3 一样是子进程、SIGTERM 后 20 秒 SIGKILL。Orca 路线要加的 ptyd 对应 Orca 的 daemon（第 4 节）。

## 2. 编排核心

### 2.1 T3 Code：命令 → 事件 → 副作用

代码在 `apps/server/src/orchestration-v2/`（12.8 万行）。三个核心服务：

| 服务 | 文件 | 做什么 |
| --- | --- | --- |
| `OrchestratorV2` | `Orchestrator.ts`（**19,219 行，一个文件**） | 按线程串行处理命令，读投影，决定事件和 outbox 副作用，不做 I/O |
| `EventSink` | `EventSink.ts`（1,384 行） | 一个事务写事件、投影、命令回执、outbox；提交后通知订阅者 |
| `OrchestrationEffectWorkerV2` | `EffectWorker.ts`（1,176 行） | 提交后执行副作用，结果作为新命令回灌 |

**数据库**（`apps/server/src/persistence/Migrations/055_OrchestrationV2.ts` 和 `OrchestrationV2/*.ts`，共 148 个编号迁移）：

- `orchestration_v2_events`：`sequence` 自增主键、`event_id` 唯一、`command_id`、`thread_id`、`run_id`、`node_id`、`provider`、`raw_event_id`、`event_type`、`occurred_at`、`payload_json`。
- `orchestration_v2_command_receipts`：`command_id` 主键、`status`、`result_sequence`、`error`。重复的命令返回 `replayed`。
- **15 张投影表**：threads、runs、run_attempts、nodes（执行树）、provider_sessions、provider_threads、provider_turns、runtime_requests（审批、提问、密钥请求）、messages、plans、turn_items、checkpoint_scopes、checkpoints、context_handoffs、context_transfers。
- `orchestration_v2_effect_outbox`：`status`（pending / running / succeeded / failed / cancelled）、`attempt_count`、`available_at`（重试的时间）、`lease_owner` + `lease_expires_at`（租约）、`last_error`。

**EventSink 的条件写入**是我们没有的：`writeIfRunCurrent`、`writeIfProviderThreadOwner`、`writeIfProviderThreadUnchanged`、`writeIfTurnItemUnchanged`、`writeIfSubagentUnchanged`。agent 的事件常常迟到（turn 已经结束、run 已经被替换），条件写入让迟到的事件在事务里被拒绝，而不是覆盖新状态。

**副作用种类**（`EffectOutbox.ts`）：`provider-turn.start / interrupt / steer / restart`、`provider-session.detach / apply-model-selection / apply-thread-title`、`provider-runtime.continue`、`runtime-request.respond`（回答审批）、`provider-thread.rollback`、`checkpoint.capture`、`thread-title.generate`、`delegated-tasks.stop`、各种 cleanup（终端、预览、附件、定时任务）、`thread-content.purge`。

**EffectWorker 并发**：默认多个 worker 用租约认领副作用；标题生成最多占 `concurrency - 1` 个，留一个给其他工作。

**几条规则**（`docs/internals/01_architecture.md`）：

- 命令确认只表示意图已提交，不表示副作用完成。
- 事件只保留一个回放窗口，**投影是权威数据**，所以不能从头重建；但保留的事件必须跨版本可解码。
- 恢复时，绑定在已丢失 provider 进程上的副作用**标为退役，不重放**。
- **turn 结束和收尾是两个里程碑**：provider turn 一结束，run 记为 completed；turn 结束时的 checkpoint 作为副作用稍后捕获，捕获提交前命令决策仍把 run 看作 waiting，所以 steer、排队、回滚都排在它后面。
- checkpoint 用隐藏 Git ref；回滚前如果 provider 不能回滚对话，**先拒绝，再碰文件**。

### 2.2 Orca：可变状态表 + 回执

代码在 `src/main/runtime/orchestration/`。它有**自己的 SQLite**，约 85 张表（`db/schema/*.ts`），**不是事件溯源**：

- 核心表：`runs`、`tasks`、`dispatch_contexts`、`worker_dispatches`、`messages`、`deliveries`、`decision_gates`、`coordinator_runs`、`question_threads`、`mail_wake_attempts`。
- `tasks`（`create-graph-tables-sql.ts`）：`status` 是 CHECK 约束的枚举（pending / ready / dispatched / completed / failed / blocked），`deps` 是 JSON 数组（任务 DAG），`spec`、`result` 是文本。
- `dispatch_contexts`：`contract_version`、`launch_token_hash`、`assignee_handle`、`assignee_pane_key`：每次派工有自己的 token 和版本。
- **幂等**靠 `mutation_receipts`、`mutation_receipt_ledger`、`mutation_caller_identities`：同一个调用者的重复修改返回同一个结果。
- 其余大部分表是 bot、远程配对、联邦（另一台 Orca）和旧版本兼容（`legacy_*`）。

### 2.3 对 C3Code

C3Code 的核心已经是 T3 这一套的小版本（`decide` / `evolve`、`TeamStore` 一个事务、`Supervisor` 先记录再执行）。差别：

| | T3 | C3Code 现在 |
| --- | --- | --- |
| 权威数据 | 投影（事件只保留窗口） | 事件（启动时从事件重建，再和投影核对） |
| 迟到的事件 | 条件写入，在事务里拒绝 | 由 `decide` 检查状态；没有统一的「只在 X 没变时写」 |
| outbox | 并发 worker + 租约 + 重试时间 + 次数 | 一个队列按顺序执行；没有次数上限和重试时间 |
| 恢复 | 丢失进程的副作用退役，不重放 | 按 pending / started 决定；started 的按状态判断 |

## 3. Agent 接入

### 3.1 T3 Code：适配器

- 接口在 `packages/provider-core/src/server/ProviderAdapter.ts`（953 行）。每个会话运行时有：`events: Stream<ProviderAdapterV2Event>`，以及 `ensureThread`、`startTurn`、`resumeTurn`、`steerTurn`、`interruptTurn`、`respondToRuntimeRequest`、`rollbackThread`、`forkThread`、`readThreadSnapshot`、`compactThread` 等。可选能力用可选字段表示（`hasPendingBackgroundWork?`、`canResumeAfterRestart?`、`idleTimeoutMs?`）。
- **事件种类**：`app_thread.created`、`provider_session.updated`、`provider_thread.updated`、`provider_turn.updated`、`node.updated`、`subagent.updated`、`message.updated`、`turn_item.updated`、`steer.updated`、`background_work.updated / lost`、`command_output.delta`、`runtime_request.updated`、`plan.updated`、`turn.terminal`。
- **错误都是有类型的**：`ProviderAdapterTurnStartError`、`ProviderAdapterSteerRunUnsupportedError`、`ProviderAdapterInterruptTimeoutError`、`ProviderAdapterSessionStoppedError` 等 21 种。
- **代码量**：`orchestration-v2/Adapters/ClaudeAdapterV2.ts` **17,153 行**，`CodexAdapterV2.ts` **10,337 行**；另有 `provider/` 下的认证、安装、模型目录（约 2.4 万行）、`Drivers/` 7,500 行、`acp/` 4,700 行。
- **Claude**：Agent SDK 的 `query()`，**每种模式都装 `canUseTool`**（为了 AskUserQuestion 和 ask 规则），自己实现 `spawnClaudeCodeProcess`，用 `pathToClaudeCodeExecutable` 指向用户的 Claude Code。
- **规则**（`docs/internals/03_providers.md`）：
  - 编排和客户端只看能力，不看 provider 名字；按 **provider 实例**路由，不按 driver 种类（两个账号不共享状态）。
  - **只声明真的支持的能力**；能力开着但运行时失败算 bug。
  - **不模拟权限模式**：只开放 provider 自己能执行的模式，不靠 T3 自动回答审批来假装。
  - 健康检查必须被动：不打开会启动 MCP、运行 hook 或登录流程的会话。
  - ACP 严格按规范，不为某个 agent 加特例。
  - 用真实 provider 录制的回放测适配器，不手写协议帧。

### 3.2 Orca：终端 + hook + transcript

- **启动**：agent 目录在 `src/shared/agent-launch/catalog/`；第一条任务放在命令行参数里，之后用 bracketed paste 加回车（`agent-launch-prompt-delivery.ts`）。
- **状态两条通道**（`src/main/agent-hooks/README.md`）：
  - **managed hook**：每个 agent 的 hook、插件或扩展 POST 到本机 hook server，带状态、prompt、工具名和输入、回复、会话 id、模型、子 agent。
  - **OSC 7501**（Program Status Protocol）：agent 自己往终端流里写状态（5 种状态；blocked 的原因 permission / question / auth；一行消息；子记录）。Orca 回答 `OSC 7501 ; ?` 探测。
  - **优先规则**（`server/program-status/hook-precedence.ts`）：**hook 优先**；hook 关掉、没装、程序没有集成、或者 hook 在一个程序已经离开的状态上**沉默 2 分钟**时，OSC 7501 补上。下一个 hook 事件把状态拿回来。
  - **facet**：OSC 7501 的报告始终作为附加信息挂在行上（进度、一行消息、登录等阻塞），但**从不决定状态**；显示由一个 resolver 统一决定（`src/shared/program-status/presentation.ts`）。
  - 支持矩阵（2026-11-17）：Claude Code 2.1.295 起支持 OSC 7501（需要探测，五种状态、三种原因、子 agent）；Codex 0.163.0 只发状态，不发原因。
- **聊天视图**（`src/main/native-chat/`，16 万行）：先找 hook 报告的 transcript 路径，再按 provider 的会话 id 查找（包括多个 Codex home），读 CLI 写在磁盘上的 transcript；另有 Claude stream-json 和 ACP 的结构化连接。
- **代码量**：`main/codex/` 6.5 万行、`main/claude/` 3.4 万行、`main/acp/` 3.8 万行、`main/agent-hooks/` 2.5 万行 + `shared/agent-hook-listener/` 2.3 万行。

### 3.3 对 C3Code

- 终端运行（L4）照 Orca：hook 优先、OSC 7501 后备、2 分钟沉默规则、facet 只做附加信息。
- **T3 的两条规则要带过来**：能力只声明真的支持的（终端运行时 Codex 不能挂起审批，就不声明）；健康检查必须被动。
- Orca 的 hook 事件也会迟到；C3Code 应该像 T3 一样用条件写入处理（第 2.3 节）。

## 4. 终端 daemon（Orca）

- **RPC 消息**（`src/main/daemon/protocol/daemon-rpc-contract.ts`，343 行）：`createOrAttach`、`cancelCreateOrAttach`、`write`、`resize`、`signal`、`kill`、`detach`、`getSnapshot`、`takePendingOutput`、`pausePty` / `resumePty`、`getCwd`、`getSize`、`clearScrollback`、`listSessions`、`setSessionBackground`、`reportFocusLost`、`shutdown`、`shutdownIfIdle`。
- **协议版本**：`PROTOCOL_VERSION` 和 `PREVIOUS_DAEMON_PROTOCOL_VERSIONS`；测试规定**改协议必须升版本，已发布的版本不能改**（`daemon-protocol-bump.test.ts`）。
- **socket 端点所有权**（`src/main/daemon/AGENTS.md`、`daemon-endpoint-ownership.ts`）：
  - 只有正在发布自己的 daemon 能改端点，而且只能替换它刚证明已死的条目；谁都不删不是自己创建的名字。
  - 步骤：绑定私有的 `.p<hex>` 名字 → 排他 `link` → 遇到 EEXIST 就连接证明对方已死 → 再确认条目没换手 → 再探测一次 → 一次 `rename` → 确认还是自己的。
  - 「说不清」不等于「死了」：只有 connected 算占用，只有 refused / missing 算死；超时或 EPERM 什么都不证明。
  - 不用 `birthtimeMs` 判断条目；不写清扫器；关闭时不删端点。
  - 这套规则来自 7 轮评审、23 个缺陷，都是同一种交错：在 T 观察存活，在 T+1 改目录条目。
- **历史恢复**：`history/restoration`、`seed-transfer`、`storage`：重新连接时补上错过的输出。

**对 C3Code**：O1（ptyd）直接照这一节做：协议加版本和「升版本」测试；端点所有权照搬（Orca 是 MIT，可以复制并保留声明）。

## 5. 审批

| | T3 Code | Orca |
| --- | --- | --- |
| 方式 | `runtime_requests` 投影 + 卡片；回答走 `runtime-request.respond` 副作用 | 默认完全访问；询问模式下 Claude 的 PermissionRequest hook 被挂起，Orca 写回答；Codex 在自己的终端里问 |
| 限制 | 只开放 provider 原生支持的模式；每个请求都必须能拒绝 | Windows、WSL、SSH 上 hook 的回答到不了 Claude；Claude 有些检查只能由终端前的人批准 |

## 6. Agent 反过来调用宿主

### 6.1 T3 Code

每个线程注入一个带认证的 MCP server；MCP 客户端是**单独的受众**（PKCE OAuth），每个 MCP 工具在 `McpToolAccess.ts` 里**静态声明访问级别**；隐藏工具只是不让发现，处理函数里仍要拒绝。

### 6.2 Orca

`orca orchestration` 命令 + skill（`skill-guides/orchestration.md`）：

- 主导：`worker-start --environment local --spec … --worktree current|new-child --agent …`，同时最多约 4 个，然后**结束自己的 turn**；`send --to dispatch:<id>`（可加 `--interrupt`）、`reply --id`、`worker-read`、`inbox`、`worker-keep-open`。
- 执行：preamble 里有 Task 和 Dispatch ID；`ask` 后结束 turn，Orca 带着答案唤醒；完成时 `worker_done`。
- **绝不轮询**：脚本的 `check` 会拿走邮件，Orca 就没有东西可以唤醒你。
- **唤醒**：agent 空闲时，Orca 往它的终端里输入「You have N orchestration messages. Run `orca … check`」并回车（`mailbox/terminal-pointer/`）；投递不了就留在信箱，下次空闲再送；`mail_wake_attempts` 记录每次尝试。
- **escalation**：worker 没有 `worker_done` 就停了，带 `stopReason`：`lost`（先看 `worker-show`，存活「无法验证」时不能重试）、`exited`（进程确认退出）。

### 6.3 对 C3Code

- `c3code` 命令照 Orca 的形状（worker-start / send / reply / ask / worker_done / check），但**信箱放进事件存储**（你的决定 C）：`mail.sent`、`mail.pointer_typed`、`mail.checked`、`mail.acked` 是事件，投递是 outbox 副作用。
- 带上 T3 的规则：agent 命令端点每个命令静态声明谁能调用；身份只来自启动凭据（C3Code 的 MCP 现在已经这样）。
- escalation 的 `lost` / `exited` 区分对应 C3Code `processes.ts` 的三种检查，可以直接用。

## 7. 传输和安全

### 7.1 T3 Code（`docs/internals/04_environment-auth.md`）

- **scope 只能收窄**：配对授予一组 scope，交换凭据只能收窄不能扩大。
- 浏览器 cookie、bearer、**DPoP** 用同一个会话模型；DPoP 证明无效时直接失败，不退回 bearer。
- WebSocket 用**短期 ticket**，长期 token 不出现在 URL 里；握手成功不授予任何权限，**每个 RPC 声明并检查自己需要的 scope**（`RpcAuthorization.ts`）。
- 访客链接不是会话（HMAC token，绑定在一个分享上，任何 RPC 都不接受）。

### 7.2 Orca

本机 hook server：只听 loopback，带 token；hook 只在带 `ORCA_PANE_KEY`、端口和 token 的终端里生效。

### 7.3 对 C3Code

C3Code 是单用户、只听 127.0.0.1，T3 的 scope 体系现在用不上；但**每个 RPC 声明自己的权限**这一条值得在 L5 采用：hook 端点、agent 命令端点、用户 RPC 是三种调用者，路由表里写明谁能调哪个。

## 8. 代码组织和规则执行

### 8.1 T3 Code（`docs/internals/02_effect-services.md`）

- **一个能力是一个服务的方法**；传输层（WS、HTTP、MCP、定时任务、CLI）只做三件事：解码、调一个方法、映射错误。理由：同一个能力有五种入口，写在 handler 里别的入口就用不到。
- **服务模块的形状**：错误和 schema → `Context.Service` tag（接口内联）→ `make` → `layer`；依赖从环境 `yield*`，不当参数；用命名空间导入（`import * as Foo`），不用改名导出。
- `Effect.fn("Service.op")` 自动产生 span；`runPromise` 只在应用边界（React、CLI、原生回调）。
- **错误**：`Schema.TaggedError` + 结构化属性；消息不能拼 `cause`；属性里不能有原始负载、命令参数、URL 查询串、凭据。
- **执行**：
  - `oxlint-plugin-t3code`：**36 条**自定义规则，多数是测试和界面约定（`no-wall-clock-in-tests`、`no-polling-loop-in-tests`、`prefer-effect-fn`、`prefer-catch-tags`、`require-suppression-reason`、`no-rpc-permission-bypass`、`no-raw-mcp-registration` …）。
  - **包边界**用 `vite.config.ts` 里 5 组 `eslint/no-restricted-imports`（例如 `source-control-*/src/shared` 不能导入 client-runtime 或 `client/*`、`server/*`）；provider 包只能导入 `@t3tools/provider-core/server/*`、contracts、shared。
  - knip：没用的导出让 CI 失败。
  - `.macroscope/check-run-agents/`：3 个 AI 审查规则（effect-service-conventions、test-signal、ui-consistency）。

### 8.2 Orca

- `AGENTS.md` 和各目录的 AGENTS.md（如 daemon）写规则；**测试是例外**：只给解析器、安全边界、持久化、并发不变量、跨平台路径写测试，其他改动靠实际运行（CDP 截图、CLI）证明；关键流程放在 golden E2E journeys。
- 没有看到导入边界的检查。

### 8.3 对 C3Code

- 之前写「T3 约 68 条 oxlint 规则」不准：现在是 **36 条**，而且**分层主要靠 `no-restricted-imports` 和包的 `./server`、`./client` 导出**，不是自定义插件。我们的导入测试（决定 D）做的是同一件事。
- T3 的服务模块形状和错误规则可以直接写进 C3Code 的约定（C3Code 已经用 Effect）。

## 9. 对 ARCHITECTURE-PLAN.md 的修改建议（2026-12-08 你选「Apply all 7」，已写进那份设计的 2.1 节和第 10 节）

| # | 建议 | 来自 | 放在哪一步 |
| --- | --- | --- | --- |
| 1 | **条件写入**：`TeamStore` 加「只在 run / agent / turn 没变时写」，迟到的 agent 事件和 hook 事件在事务里被拒绝 | T3 `EventSink.writeIf*` | A2–A3 之间，O4 之前 |
| 2 | **outbox 加次数和最后错误**：每个意图记 `attempt_count`、`last_error`、`available_at`；仍然按顺序执行（C3Code 规模小，不需要租约和并发 worker） | T3 effect_outbox | A3 |
| 3 | **恢复规则写明**：绑定在已丢失进程上的副作用标为退役，不重放 | T3 01_architecture | A3 |
| 4 | **能力和权限诚实**：终端运行只声明真的能做的（Codex 不能挂起审批）；健康检查必须被动 | T3 03_providers | A5、O3 |
| 5 | **ptyd 协议版本 + 升版本测试 + 端点所有权协议** | Orca daemon | O1 |
| 6 | **hook 与 OSC 7501 的优先规则和 facet** 原样照搬 | Orca agent-hooks | O4 |
| 7 | **服务模块形状和错误规则**写成 C3Code 的约定，L5 路由表写明每个端点的调用者 | T3 02_effect-services、RpcAuthorization | A1 |

另外改正 ARCHITECTURE-PLAN.md 第 7 节的两处：T3 的 oxlint 规则是 36 条，分层靠 `no-restricted-imports`；T3 的规模按产品代码约 137 万行，Orca 约 377 万行。
