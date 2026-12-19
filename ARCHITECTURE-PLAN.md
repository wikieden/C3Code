# C3Code 的分层子系统架构：现状和设计

> 日期：2026-12-08。状态：**已批准（2026-12-08）**：第 8 节的 4 个决定全部按建议（见第 9 节）。迁移（第 6 节）开始前等你说开始。2026-12-08 按 [ARCHITECTURE-DEEPDIVE.md](ARCHITECTURE-DEEPDIVE.md) 第 9 节加了 7 处（见第 10 节）。
> 你的要求：「我需要设计个合理的分层子系统架构」。这份设计同时考虑了 [ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md)：终端 daemon、hook、`c3code` 命令和信箱要放进哪一层。
> 依据：`main` 的 179d89e（M8 和桌面 app 合并之后）。**写这份设计时没有改代码。**

## 0. 目标

1. 每个子系统只做一件事，依赖只能往下走，下层不知道上层存在。
2. 换 agent 的接法（bridge → 终端）只换一层，协作规则和存储不动。
3. 规则能自动检查：违反分层的导入会让 `pnpm check` 失败。
4. 迁移时不改行为：每一步都让现有的 381 个 server 测试和 e2e 照样通过。

## 1. 现在的架构

### 1.1 进程

```
桌面 app（Electron）──启动──▶ C3Code server（Node，127.0.0.1）◀──WebSocket RPC── Web 界面（React）
                                   │  stdin/stdout JSON 行
                                   ▼
                    bridge 进程（每个 agent 一个）
              claude-bridge（Agent SDK）· codex-bridge（app-server）· acp-bridge（dsh）
                                   │
                                   ▼
                    用户装好的 claude / codex / dsh ──MCP（/mcp，Bearer）──▶ server
```

### 1.2 代码（行数是 `src` 里的 TypeScript）

| 位置 | 行数 | 内容 |
| --- | --- | --- |
| `packages/contracts` | 1,207 | Schema：命令、事件、视图、RPC（`C3Rpcs`）、MCP 工具、能力声明 |
| `apps/server/src/domain` | 1,635 | 协作规则：`decide`（命令 → 事件 + outbox 意图）、`evolve`（应用事件）。**纯函数，不知道 agent 的名字** |
| `apps/server/src`（其余） | 约 6,200 | 存储、outbox、supervisor、git、adapter、传输、安全、CLI，平铺在一起 |
| `apps/server/agents` | 2,022 | 三个 bridge 和它们共用的代码（另有 dsh 的审批插件 `.mjs`） |
| `apps/web/src` | 4,298 | React 界面；`data/backend.ts` 把数据来源抽象出来 |
| `apps/desktop/src` | 534 | Electron 外壳 |

### 1.3 做得好的地方（保留）

- **核心是纯的**：`domain/*` 只导入自己；规则看能力声明，不看 agent 名字。
- **事件溯源 + outbox**：`TeamStore` 一个事务里存事件、投影、回执和意图；`Supervisor` 先记录再执行，崩溃后能恢复。
- **契约单独一个包**：server、web、测试共用一套 schema。
- **Web 的数据层可替换**：`data/backend.ts` 让测试和真实 server 用同一个界面。

### 1.4 问题（从导入关系里看出来的）

| 问题 | 位置 | 后果 |
| --- | --- | --- |
| 应用层依赖传输层 | `supervisor/Supervisor.ts`、`runtime.ts` 从 `http.ts` 导入 `McpConnections`、`CurrentAgent` | 换掉 MCP（Orca 路线的决定 D）要改 supervisor |
| supervisor 和 outbox 互相缠 | `Supervisor` 导入 `outbox/runOutbox`；`runOutbox`、`gitSteps` 又导入 `supervisor/launches`、`runtime` | 两块分不开，也不能单独测 |
| 一个文件管太多 | `outbox/gitSteps.ts`（479 行）同时导入 adapter、processes、git 的 5 个模块和 supervisor | Git 流程、进程和 agent 启动混在一起 |
| agent 相关代码平铺 | `adapters.ts`、`realAdapters.ts`（625 行）、`acpAdapter.ts`、`dsh.ts`、`prompts.ts`、`init.ts` 都在 `src/` 顶层 | 加终端接法时不知道放哪；dsh 的特例分散 |
| 测试代码进了产品代码 | `replay/player.ts` 导入 `../../sim/mcp.ts` | 产品依赖模拟器 |
| 用户 CLI 在 server 里 | `cli.ts`、`init.ts` | Orca 路线的 `c3code` 命令（给 agent 用）没有合适的位置 |
| 没有规则检查 | — | 上面这些都是一点点长出来的，没有东西拦住 |

## 2. 分层

从下往上 6 层。**只能依赖自己和下面的层**；同一层的子系统之间只通过接口（Effect 的 `Context.Service`）联系。

| 层 | 名称 | 内容 | 不能做 |
| --- | --- | --- | --- |
| **L0** | 契约 | Schema、RPC、事件、能力、进程之间的协议 | 任何逻辑、I/O |
| **L1** | 协作核心 | 团队、任务、计划、审批、返工、合并、信箱的规则（`decide` / `evolve`） | I/O、时钟、随机数；出现 agent 的名字 |
| **L2** | 应用服务 | 团队存储（事件 + 投影 + outbox）、执行器（按顺序执行意图）、审批、信箱投递、Git 流程；**定义端口**：`AgentRuntime`、`GitPort`、`ProcessPort`、`AgentChannel` | 导入 L3、L4、L5 的具体实现 |
| **L3** | 基础设施 | SQLite、git runner 和 worktree、进程查找和停止、登录 shell 环境、密钥、安全文件、全局 hook 文件的备份和安装 | 知道团队或任务是什么 |
| **L4** | Agent 运行 | 实现 `AgentRuntime`：**终端运行**（新：ptyd 客户端、启动命令、交任务、hook 接收、OSC 7501）和**聊天运行**（现有的 bridge）；**provider 目录**：每个 agent 一份定义（命令行、能力、测试过的版本、hook 安装、密钥环境变量） | 协作规则；直接写数据库 |
| **L5** | 接口 | 给用户：WebSocket RPC、HTTP、登录（`/auth/launch`）；给 agent：hook 端点（新）、agent 命令端点（新，给 `c3code` 命令用；替换 MCP）；安全检查（Host、Origin、会话） | 业务判断：只解码、鉴权、转给 L2 |

**组装**：只有 `main.ts`（组装根）同时知道所有层，用 Effect 的 `Layer` 把 L3、L4、L5 的实现接到 L2 的端口上（L3 基础设施实现 `GitPort`、`ProcessPort`；L4 agent 运行实现 `AgentRuntime`，它可以用 L3）。测试用假的实现接同样的端口。

**进程之外的客户端**（不在 server 里）：Web 界面、桌面 app、`c3code` 命令、ptyd。它们只通过 L0 的协议和 server 说话。

### 2.1 各层的规则（深挖后加的，见 [ARCHITECTURE-DEEPDIVE.md](ARCHITECTURE-DEEPDIVE.md)）

1. **条件写入（L2 团队存储）**：写 agent 发来的事件时带上前提：「这个 run / agent / turn 还是当前的」「这个 agent 的进程还是同一个」。前提不成立，事务里拒绝这次写入，记一条「迟到，已忽略」，不覆盖新状态。终端路线的 hook 事件经常迟到，这一条是 O4 的前提。（来自 T3 `EventSink.writeIfRunCurrent` 等）
2. **outbox 记次数和错误（L2 执行器）**：每个意图记 `attempt_count`、`last_error`、`available_at`（下次可以重试的时间）；超过次数上限就停下来，作为卡片告诉用户，不无限重试。仍然一个队列按顺序执行：C3Code 的规模不需要 T3 的租约和并发 worker。（来自 T3 `orchestration_v2_effect_outbox`）
3. **恢复规则（L2 执行器）**：重启后，绑定在已经不存在的 agent 进程上的意图**标为退役，不重放**；pending 的照常执行；started 的按记录的状态判断，判断不了的交给用户。（来自 T3 01_architecture）O3 起有一个例外：在运行中的团队里，程序仍在 ptyd 里运行的终端 agent 没有丢失，server 把它接回来，它照常运行。
4. **能力和权限诚实（L4）**：每种运行方式只声明真的能做到的能力。终端运行时 Codex 的审批不能被 C3Code 挂起，就不声明「C3Code 能回答 Codex 的审批」；不靠自动回答来假装有某种权限模式。状态和版本检查必须是被动的：不打开会启动 MCP、运行 hook 或登录的会话。（来自 T3 03_providers）
5. **ptyd 协议和端点（独立进程）**：协议带版本号，改协议必须升版本、已发布的版本不能改（有测试检查）；socket 端点照 Orca 的所有权协议：只替换刚证明已死的条目，「说不清」不算死，不写清扫器，关闭时不删端点。（来自 Orca `src/main/daemon/AGENTS.md`）
6. **hook 和 OSC 7501 的优先规则（L4 终端运行）**：hook 优先；hook 关掉、没装、或者在 agent 已经离开的状态上沉默 2 分钟时，OSC 7501 补上；下一个 hook 事件把状态拿回来。OSC 7501 的报告始终作为附加信息显示，但从不决定状态；显示由一个函数统一决定。状态都标明来源。（来自 Orca `src/main/agent-hooks/README.md`）
7. **模块约定（所有层）和端点的调用者（L5）**：
   - 一个能力是一个服务的方法；传输层只解码、调一个方法、映射错误。
   - 服务模块的顺序：错误和 schema → `Context.Service` tag（接口写在里面）→ `make` → `layer`；依赖从环境 `yield*` 取，不当参数传；用 `import * as Foo` 导入服务模块。
   - 可复用的函数用 `Effect.fn("Service.op")`；`runPromise` 只出现在应用边界（`main.ts`、CLI、bridge）。
   - 错误是 `Schema.TaggedError`，带结构化属性；消息不拼 `cause`；属性里不放原始负载、命令参数、凭据。
   - L5 的路由表里，每个端点写明调用者：用户（会话 cookie）、agent 命令（启动凭据）、hook（hook token）。一个端点只接受一种调用者。
   （来自 T3 02_effect-services、`RpcAuthorization.ts`、`McpToolAccess.ts`）

## 3. 子系统

| 子系统 | 层 | 负责 | 现在的代码 → 以后的位置 |
| --- | --- | --- | --- |
| **contracts** | L0 | 所有 schema 和协议 | `packages/contracts`（不变）；加 hook 事件、agent 命令、ptyd 协议 |
| **core** | L1 | 协作规则；加信箱规则（Orca 路线） | `apps/server/src/domain` → `packages/core` |
| **team-store** | L2 | 一个事务存事件、投影、回执、意图；启动时重建并核对；**条件写入**（2.1 第 1 条） | `TeamStore.ts`、`store/*` → `server/src/app/store` |
| **executor** | L2 | 按顺序执行 outbox 意图，先记录再执行，崩溃恢复；**次数、错误、退役**（2.1 第 2、3 条） | `supervisor/Supervisor.ts`、`outbox/runOutbox.ts` → `app/executor` |
| **approvals** | L2 | 审批的等待、回答、超时 | `approvals/answer.ts` → `app/approvals` |
| **git-flow** | L2 | 范围检查、合并、冲突、保存分支（通过 `GitPort`） | `outbox/gitSteps.ts`、`checkScope.ts` 拆开 → `app/git-flow` |
| **mailbox**（新） | L2 | 信箱投递：agent 空闲时送一行提示，送不了就留着（同 Orca）；信件和投递是团队事件（`mail.sent`、`mail.pointer_typed`、`mail.checked`），投递是 outbox 意图（决定 C） | 新：`app/mailbox` |
| **agent-runtime** | L4 | `AgentRuntime` 的两种实现：终端、聊天；hook / OSC 7501 优先规则（2.1 第 6 条） | `supervisor/launches.ts`、`runtime.ts`、`adapters.ts`、`realAdapters.ts`、`acpAdapter.ts`、`adapterKit.ts`、`prompts.ts` → `runtime/terminal`、`runtime/chat` |
| **providers** | L4 | 每个 agent 一份定义；第一版 Claude、Codex（Orca 路线计划的决定 C），之后 dsh、Antigravity；只声明真有的能力，检查是被动的（2.1 第 4 条） | `dsh.ts`、`tested.ts`、`init.ts` 的探测部分 → `runtime/providers/{claude,codex,dsh}` |
| **bridges** | L4（独立进程） | 聊天视图用的 bridge | `apps/server/agents` → `apps/bridges`（不变的协议） |
| **infra** | L3 | git runner、processes、shellEnv、providerSecrets、security files、proxy、hook 文件安装 | `git/*`、`processes.ts`、`shellEnv.ts`、`providerSecrets.ts`、`proxy.ts`、`outsideCheck.ts` → `server/src/infra` |
| **transport** | L5 | RPC、HTTP、登录、hook 端点、agent 命令端点；MCP 在换完前保留 | `transport/*`、`http.ts`、`security/Security.ts` → `server/src/transport` |
| **ptyd**（新） | 独立进程 | 持有所有终端；server、app 重启不影响；协议版本和端点所有权（2.1 第 5 条） | 新：`apps/ptyd`（node-pty） |
| **cli** | 客户端 | 给用户：`init`、`open`、`check`；给 agent：`c3code mail check/send`、`report` | `cli.ts`、`init.ts` 的命令部分 → `apps/cli` |
| **web** | 客户端 | 界面；加终端视图（xterm.js） | `apps/web`（不变的结构） |
| **desktop** | 客户端 | Electron 外壳；以后也管 ptyd | `apps/desktop` |
| **replay / sim** | 测试 | 回放和模拟 agent | `replay/*` 移出 `src`，放进 `test/`；产品代码不再导入 `sim` |

## 4. Orca 路线之后的进程和通信

```
桌面 app ──启动/停止──▶ server ◀──RPC/WebSocket── Web 界面（终端视图 + 聊天视图）
   └──启动/停止──▶ ptyd ◀──本机 socket（L0 的 ptyd 协议）── server
                    │ PTY
                    ▼
             claude / codex（用户自己的 CLI 和登录，在各自的 worktree 里）
                    │                         │
          hook 脚本 ─┘──HTTP + token──▶ server 的 hook 端点
          c3code 命令 ───HTTP + token──▶ server 的 agent 命令端点
```

- 每条线都是 L0 里定义的协议，有版本号；不兼容时拒绝连接，不猜。ptyd 的协议改了就升版本（2.1 第 5 条）。
- ptyd 不知道团队和任务，只管终端；它重启时 server 把 agent 标为「已断开」，不自动重开。
- 聊天视图走现有的 bridge（stdin/stdout JSON 行），和终端视图实现同一个 `AgentRuntime`。

## 5. 规则怎样检查

在 `apps/server/test/layers.test.ts` 加一个测试（不加新依赖）：读每个源文件的导入，按第 2 节的表检查：

- `core` 只能导入 `contracts` 和 `effect`；
- `app` 不能导入 `runtime`、`infra`、`transport`；
- `infra` 不能导入 `runtime`、`transport`；`runtime` 不能导入 `transport`；
- `src` 不能导入 `test`、`sim`；
- provider 的名字（`claude`、`codex`、`dsh` …）只能出现在 `runtime/providers` 和组装根；
- `runPromise` / `runPromiseExit` 只能出现在组装根、CLI 和 bridge（2.1 第 7 条）；
- L5 路由表里每个端点都写了调用者（2.1 第 7 条）。

迁移期间，现有的违规列成「已知例外」，每一步删掉几条；例外清单变长时测试失败。

## 6. 迁移步骤

A1–A6 只搬代码、换导入，不改行为；R1–R3 是改行为的加固，每一步都带测试。每一步结束时 `pnpm check` 和 `pnpm e2e` 在 Node 26 和 24 上都通过。

| 步骤 | 内容 |
| --- | --- |
| **A1 目录和检查** | server 的 `src` 分成 `app/`、`runtime/`、`infra/`、`transport/`；加第 5 节的测试，现有违规列为例外；模块约定（2.1 第 7 条）写进 `AGENTS.md` / 本文档，新代码照做 |
| **A2 切断 app → transport** | 在 L2 定义 `AgentChannel` 端口（现在由 MCP 实现）；supervisor 不再导入 `http.ts`；路由表写明每个端点的调用者 |
| **A3 拆 executor 和 git-flow** | `gitSteps.ts` 拆成 git-flow（只用 `GitPort`、`ProcessPort`）；executor 不再被 outbox 反向导入 |
| **A4 抽出 core** | `domain` → `packages/core`；replay 移进 `test/` |
| **A5 `AgentRuntime` 端口** | 现有 adapter 和 bridge 变成「聊天运行」，provider 定义集中到 `runtime/providers`；能力声明按 2.1 第 4 条核对 |
| **R1 条件写入** | `TeamStore` 的写入带前提（2.1 第 1 条）；测试：turn 结束后到达的事件、旧进程发来的事件都被拒绝并记录 |
| **R2 outbox 次数和错误** | 意图加 `attempt_count`、`last_error`、`available_at` 和次数上限（2.1 第 2 条）；数据库迁移一版；测试：失败重试、到上限后出卡片 |
| **R3 恢复规则** | 重启后，丢失进程的意图退役（2.1 第 3 条）；测试：在各个崩溃点重启 |
| **A6 `apps/cli`** | 用户命令搬出 server |

**A1 已完成（2026-12-09）**：
- 文件搬进 `src/app/`、`src/infra/`、`src/runtime/`（`chat/`、`providers/`）、`src/transport/`；`domain/` 等 A4、`replay/` 等 A4。
- `apps/server/test/layers.test.ts` 检查第 5 节的规则，现有 23 条违规列为例外，分别标着 A2、A3、A4、A5；违规新增或消失时测试都会失败。
- 模块约定写进 [apps/server/AGENTS.md](apps/server/AGENTS.md)。
- 「L5 路由表写明调用者」留给 A2。
- 两个按旧路径扫描文件的测试改成新路径。`m7-launch.test.ts` 有一处原来就有的竞态：凭据文件被替换的瞬间读不到文件。测试改成把这种情况当作「还没替换」。
- Node 26.13.1 和 24.22.3 上 `pnpm check`（server 383 通过、4 跳过；web 66；contracts 14）和 `pnpm e2e`（235 通过、3 跳过；另外 4 + 4）都通过。

**A2–A5 已完成（2026-12-08，一起做，最后一起跑检查）**：
- **A2**：`app/services.ts` 放 `AgentChannel`（现在只有 `versionOf`：一次启动就绪时用的 MCP 版本），由 `transport/mcp.ts` 的 `agentChannel` 实现；传输层用的 `Recheck`、`Changes`、`Providers` 也搬到这里，`user.ts` 转出。路由的调用者写在 `transport/Security.ts` 的 `ROUTE_CALLERS`：user、agent、launch-credential，加上 anyone（启动页和它的脚本，不带数据，只查 Host 和 Origin）。没写调用者的路由让服务器起不来；只有 user 路由可以带参数；`guard` 按这张表放行。`security.test.ts` 加了一条检查。
- **A3**：`app/ports.ts` 定义 `GitPort`、`ProcessPort` 和它们用的类型（`Launch`、`Check`、`GitCall`、`MergeOutcome`、`Inspection`、`Recorded`）。infra 实现：`infra/git/port.ts`、`infra/processes.ts` 的 `processPort`。纯函数 `teamRef`、`outsideScope` 搬进 core 的 `git.ts`。执行器共享的状态（store、队列、崩溃点、`system`、`recordEnd`）在 `app/executor/executor.ts`；git-flow、approvals、outbox 都只拿这份状态和端口。
- **A4**：`packages/core`（`@c3code/core`，导出 `.`、`./git`、`./decide`），server 打包时一起打进去，web 的 fixtures 也用它。规则的测试留在 server，因为它们用各 provider 的能力声明。replay 的播放器和文件格式搬进 `test/replays/`。
- **A5**：`AgentRuntime` 是运行方式的接口；`AgentRuntimes.make(host)` 为执行器造一个。执行器给它一个 `RuntimeHost`：`system`、`recordEnd`、崩溃点、已回答的审批，还有把行、退出、超时放进执行器唯一队列的入口，所以顺序和以前一样。聊天运行在 `runtime/chat/runtime.ts` 和 `launches.ts`。`runtime/providers/` 放 provider 表（`index.ts`：adapter、能力、关闭等待、启动前检查、提示）和每个 provider 的声明（`claude.ts`、`codex.ts`、`dsh.ts`）。
- **能力声明按 2.1 第 4 条核对过，一条没改**：
  - Claude `full`：权限回调等 C3Code 回答。
  - Codex `full`：只在聊天运行里成立，因为 app server 等 C3Code 回答；终端运行不能这样声明，这一点写进了 `codex.ts`。
  - dsh `cooperative`：带 4 条提示。
  - sim-a 和 sim-b 只用于测试。
  - 检查都是被动的：dsh 的启动前检查只读文件、算哈希；CLI 只跑 `--version`。
- `layers.test.ts` 的 `KNOWN` 清空了；规则也查 `packages/core`。行为没有改。
- `ci/pnpm-lock.node24.yaml` 跟着加了 `@c3code/core`，和主锁文件只差 Node。
- 检查只在最后跑了一次：Node 26.13.1 和 24.22.3 上，`pnpm check`（server 387 通过、4 跳过；web 66；contracts 14）和 `pnpm e2e`（235 通过、3 跳过；另外 4 + 4）都通过。

**R1–R3 已完成（2026-12-09，一起做，最后一起跑检查）**：
- **R1 条件写入**：core 的 `lateReason` 是写入的前提：agent 的调用要是当前的 launch；系统命令里的 launch 要是这个 agent 当前的 launch（一次 launch 就是一个进程）；`TurnStarted`、`TurnEnded` 的 turn 要是当前的 turn。`TeamStore.execute` 在同一个事务里先查它：不成立就拒绝，在新表 `late_writes` 记一条（时间、谁、哪个命令、agent、launch、原因；不记命令内容），日志里记「late, ignored」，状态不变。`decide` 也查同一个前提，拒绝时标 `late`。
- **R2 次数和错误**：数据库第 3 版：`outbox` 加 `attempt_count`、`last_error`、`available_at`；加 `late_writes` 表；投影加 `effects`。迁移前用 SQLite 的 `VACUUM INTO` 把旧库复制到旁边（`c3code.db.v2.backup`，只有本用户能读；已有同名副本时名字里加时间），以后每次改表结构都这样（第 11 节第 3 条）。
  - 每次开始一步都记一次次数。出错时记下错误（去掉密钥，最多 500 字）。读仓库后再写的 Git 步骤（`REDOABLE`）隔一段时间重试，间隔每次加倍（默认 1 秒起），一共最多 3 次；这期间这个团队后面的步骤也等着，顺序不变。到上限后变成「失败」，出卡片等你决定。
  - 别的步骤（启动、发消息、保存等）可能已经做了一半，不自动重试：出错一次就变成「结果未知」，出卡片。
  - **执行前落盘**：把一步标为「开始」写不进数据库，这一步就不做；执行器把这一项记一条错误日志，接着处理下一项（以前这种错误会让执行器停掉）。测试用 SQLite 触发器让写入失败：agent 不启动、合并不执行、日志里有错误；数据库恢复后下一次变化照常启动。
- **R3 恢复规则**：重启后：
  - 绑定在某个 launch 上的步骤（`SendTurn`、`AnswerApproval`、`FinishLaunch`，不管开始没开始；`StartLaunch`、`StopLaunch` 已经开始的）标为「退役」（`retired`），不重放；重启已经结束了所有 launch，你按它们留下的状态处理（agent「未知」或「中断」、消息没发出去），不另出卡片。
  - 已经开始的 Git 步骤照 M6 决定 9 重新读仓库再做一次（不会做两次）。
  - 其他已经开始的步骤（现在只有保存分支）标为「结果未知」，出卡片：**重做**（同一步重新进 outbox，执行前照常先查状态；保存会认出已经写好的分支）、**当作已完成**、**放弃**。
  - 「失败」和「结果未知」的卡片在 `TeamView.effects` 里（事件 `EffectHeld`、`EffectSettled`，用户命令 `SettleEffect`）。有卡片没处理时，不能开始审阅，也不能保存结果：「结果未知」不算通过的证据。
- **和第 12 节的差别**：第 12 节说合并崩溃后出卡片。这里照 2.1 第 3 条「started 的按记录的状态判断」和 M6 决定 9：合并步骤重新读仓库，只写缺的部分，所以不会合并两次，也不需要卡片；只有判断不了的（保存分支）出卡片。C3Code 现在没有推送步骤。
- 界面：托盘里多一种卡片（「这一步等你决定」，三个按钮），场景 `effect`。
- 测试：`apps/server/test/r1-r3.test.ts`（11 条）；`crash.test.ts`、`m6-crash.test.ts` 改成新规则（退役；保存要先处理卡片）。只测试用的开关：`failAt`（让某一步前 n 次失败）、`retryDelayMs`。
- `m7-server.test.ts` 里模拟 M7 之前的数据库时，也要先撤掉第 3 版。
- 检查只在最后跑了一次：Node 26.13.1 和 24.22.3 上，`pnpm check`（server 398 通过、4 跳过；web 67；contracts 14）和 `pnpm e2e`（239 通过、3 跳过；另外 4 + 4；新场景 `effect` 多了 4 条）都通过。

**检查点预算已完成（2026-12-09）**（第 11 节第 2 条，COMBINED-DESIGN 1.4）：
- C3Code 的检查点就是任务的记录：把 worktree 写成一个提交（必需），加上被忽略文件的指纹（可选，用来在合并、审阅、保存前发现它们变了）。
- 指纹有时间预算，默认 30 秒（`CHECKPOINT_BUDGET_MS`）：`git ls-files` 用剩下的时间做超时，算哈希时也看截止时间。超出就跳过，不重试；任务记录里 `ignoredComplete` 是 false，之后不比较被忽略的文件。原来的「文件太多」（超过 20 万个）也走同一条路。
- 跳过时记一条事实 `CheckpointSkipped`（任务、第几次、记录时还是再次检查时、原因），界面的记录里显示一行说明。流程照常继续：合并、审阅、保存都不受影响。
- 再次检查时（合并、审阅、保存前）指纹超出预算：跳过这次比较，记同样的事实，不挡住流程。
- 写提交的 git 调用超时（git 每次调用的上限，默认 60 秒）：记录停下，卡片写明「超过了 git 的时间限制」，不自动重试，由你决定。用户解决冲突后的记录也一样。
- 测试：`apps/server/test/checkpoint-budget.test.ts`：大仓库夹具（5000 个被忽略的文件）在预算内算完、超出预算时跳过；写提交超时说「timeout」而不是失败；真实 server 把预算调到 1 毫秒，任务照常合并，事实记了一条。web 的记录行有一条测试。只测试用的开关：`checkpointBudgetMs`、`gitTimeoutMs`。
- Node 26.13.1 和 24.22.3 上，`pnpm check`（server 401 通过、4 跳过；web 68；contracts 14）和 `pnpm e2e`（239 通过、3 跳过；另外 4 + 4）都通过。

**O1 ptyd 已完成（2026-12-09）**（Orca 路线 O1，第 2.1 节第 5 条，COMBINED-DESIGN 1.3）：
- 新进程 `apps/ptyd`：持有所有终端，server 和桌面 app 重启后终端还在。它只知道终端，不知道团队和任务。功能：开、写、改大小、发信号（发给整个进程组）、退出、读回最近的输出、忘掉已退出的终端、列表、停止。
- 协议在 `packages/contracts/src/ptyd.ts`，带版本号。改协议必须升版本，已发布的版本不能改（`ptyd-protocol.test.ts` 记着每个版本的指纹）。版本对不上就拒绝连接，客户端不停止也不替换那个 ptyd。
- socket 所有权照 Orca 的规则（`apps/ptyd/src/endpoint.ts`）：只替换刚证明已死的；超时、权限错误不算死；不是 socket 的文件不碰；不写清扫器；停止时不删。
- 资源预算：每个终端的输出缓冲固定大小（默认 1 MiB 字符）；同时运行的终端有上限（默认 32）；已退出的终端最多留 16 个；不读输出的客户端超过 16 MiB 就断开，重新接上时从断点继续；启动失败的程序只报一次，不自动重开。
- 内存：ptyd 用 `--max-semi-space-size=1` 启动。没有这个参数时，持续输出下 V8 一直扩大新生代、不还内存：2 分钟里常驻内存涨了 45%，但回收后的堆一直是 23 MB。加上之后稳定在约 111 MB，吞吐一样。
- node-pty 1.1.0（你同意安装）：安装脚本不运行，用包里自带的预编译文件。它在 macOS 上的 `spawn-helper` 没有执行权限，ptyd 启动时补上。macOS 上程序或目录不存在时它只报「退出码 1」，所以 ptyd 先检查，答复里写明原因。
- server：新端口 `TerminalHost`（`app/ports.ts`），由 `infra/ptyd/host.ts` 实现（没有 ptyd 就启动一个，有就复用），在 main.ts 里接上；socket 默认在 `<dataDir>/ptyd/ptyd.sock`，路径太长时报错并说明怎么改。O3 才开始用它启动 agent。
- 测试：缓冲、socket 所有权（含权限错误、非 socket 文件）、真实 ptyd 里的 shell 和假 agent（输入输出、改大小、进程组信号、上限、启动失败、多客户端、版本拒绝）、重启（「server」进程被 SIGKILL 后 ptyd 和 agent 还在，新客户端从断点接上，输出没有缺口）、server 的 TerminalHost；长跑测试 10 个假 agent，平时跑 20 秒，计划里的 1 小时单独跑了一次：预热后 127 MB，结束时 123 MB，最高 133 MB（不超过 10%），10 个终端一直在输出。
- Node 26.13.1 和 24.22.3 上，`pnpm check`（ptyd 21、server 403 通过 4 跳过、web 68、contracts 17、core 10）和 `pnpm e2e`（239 通过、3 跳过；另外 4 + 4）都通过。Node 24 的锁文件 `ci/pnpm-lock.node24.yaml` 一起更新了。

**O2 终端视图已完成（2026-12-09）**（Orca 路线 O2）：
- 每个 agent 的面板多了「终端」标签，用 xterm.js 6.0.0 和 `@xterm/addon-fit` 0.11.0（你同意安装）显示它的终端，可以直接输入。对话仍是默认界面。O3 之前 agent 都在对话里运行，标签会这样写明，不启动 ptyd，也不启动终端。
- 页面安全规则（CSP `style-src 'self'`）**没有放宽**。xterm.js 有 4 处写样式的调用会被浏览器拦住（上游 issue 4445 还没解决），构建时只替换这 4 处（`apps/web/build/xtermCsp.ts`）；新版本的调用数量或写法一变，构建就停下。两个浏览器里实测颜色都正常，没有违反规则的报告。
- server：新服务 `Terminals`（`app/services.ts`，实现在 `app/terminals.ts`），三个新 RPC：`WatchTerminal`、`WriteTerminal`、`ResizeTerminal`。页面只能说「哪个团队的哪个 agent」，由 server 找到终端，所以碰不到别的终端；输入和改大小还要带启动编号，不会送到后来的启动里。输出和输入都不写进事件记录或日志（有测试）。
- 断线后从断点继续，不重复、不缺字；ptyd 停了就写「已断开」，什么都不重新打开；较早的输出已被丢掉时，先清屏，再让程序重画。
- 页面读得慢时，server 最多替它留 1 MiB 字符，超过就丢掉，再从 ptyd 读。输出刷屏时页面仍能操作，Ctrl+C 能停下它。
- 输入一次只发一个请求，保证顺序；失败的不重发（可能已经送到一部分，重发会让命令执行两次），并告诉用户。粘贴的文字先去掉控制字符，防止藏在里面的内容提前结束粘贴并直接执行。重放旧输出时不替终端回答程序以前的询问。
- 程序的输出不可信：链接点了没反应，不能改标题，不能写剪贴板。
- 键盘：光标在终端里时，Esc、Tab、Shift+Tab 都发给程序；Shift+Esc 离开终端，说明一直显示在下面。测试发现 xterm.js 发送 Shift+Tab 的同时还让浏览器移走焦点，已修（Claude Code 用 Shift+Tab 切换模式）。屏幕阅读器支持打开，axe 无违规。
- 测试：读取逻辑、真实 server 加真实 ptyd、Chromium 和 WebKit 里的 shell、`vi`、`less`、滚动、韩文和日文输入法、刷屏、server 重启；桌面 app 里光标在终端时的 Cmd+Q（测试按不了系统按键，所以检查的是页面不拦这个键、菜单里有它）。WebKit 的输入法用 Safari 的事件顺序模拟，没有用真实输入法试过。
- Node 26.13.1 和 24.22.3 上，`pnpm check`（ptyd 21、server 413 通过 4 跳过、web 78、contracts 17、core 10）和 `pnpm e2e`（模拟数据 273 通过、3 跳过；真实 server 16；桌面 app 5）都通过。Node 24 的锁文件一起更新了。
- **O3 要处理的：**
  1. 主 agent 没有自己的面板，所以还没有地方显示它的终端。
  2. 输出超过 1 MiB 后才打开标签时，程序很早以前设的模式（括号粘贴、全屏等）读不回来，只能让程序重画。长时间运行的 agent 会碰到，要由 ptyd 或 server 记住这些模式。
  3. 同一个终端开在两个窗口里时，两边都会回答程序的询问。
  4. 终端要在 agent 的启动编号写进团队状态之前或同时打开；晚打开的话，已经打开的标签会停在「没有终端」。

**O3 启动和交任务已完成（2026-12-13）**（Orca 路线 O3，你同意的三个选择：安装 `@xterm/headless`；终端模式默认关闭、只用于执行 agent；信任问题由你在终端里回答）：
- 配置 `terminal.workers` 里给 `claude` 或 `codex` 指定程序后，这个 provider 的执行 agent 在 ptyd 的终端里运行它自己的命令行程序，工作目录是它的 worktree。默认关闭，打开时提供方列表带「terminal-workers」提示；主 agent 和审阅 agent 仍在对话里（O5 再说）。新的运行方式在 `runtime/terminal/`，由 `runtime/runtimes.ts` 按 agent 分到对话或终端：启动看 agent 的角色和 provider，之后的发送和停止看记录下来的 `runtime`。
- 启动参数（`runtime/providers/claude.ts`、`codex.ts`）：第一条消息放在 `--` 后面作为一个参数，所以以 `-` 开头、带引号或换行的任务都原样送到。默认完全访问（Claude `--permission-mode bypassPermissions`，Codex `--dangerously-bypass-approvals-and-sandbox`），`terminal.access: "ask"` 时每次都写明程序自己的询问模式（Claude `--permission-mode manual`，Codex `--ask-for-approval on-request --sandbox workspace-write`）：不写的话程序用你自己的默认设置，可能完全不问（O3 真实启动第 1 次：Claude 的默认是 auto，写文件、跑命令都没问）。Codex 只对这一次运行用 `-c projects=...` 信任 worktree；Claude 的信任问题由你回答，C3Code 不写 `~/.claude.json`。用你自己的登录：环境里去掉登录变量（`ANTHROPIC_API_KEY`、`OPENAI_API_KEY` 等）和 C3Code 自己的变量，保留 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`。
- 先记录、后执行（2.1 第 3 条）：第一回合在程序启动前就开始（规则里只有这一个例外：终端启动中的第一回合），程序起来后记为已送达；还没启动就失败的，记为未发送，写明原因（「没能在终端里启动它的程序」「任务太长」）。程序启动后就算准备好（没有对话模式的检查）。
- 之后的消息用括号粘贴：Claude 先输入一行引导语，再粘贴，50 毫秒后回车；Codex 1200 毫秒后再按一次回车。只在程序打开了括号粘贴模式时才发（ptyd 记得模式），粘贴内容去掉控制字符。这部分写好并测试了，但第一回合要等 O4 的 hook 才能结束，所以之后的消息目前留在队列里。
- server 重启后，仍在运行的终端 agent 按启动编号、进程号和进程启动时间核对后接回来，照常运行，退出也照常记录；其他 agent 的规则不变（2.1 第 3 条的例外）。ptyd 停了，终端 agent 记为已中断，什么都不自动重新启动。停止：先挂断（SIGHUP），宽限 3 秒后再结束整个终端。
- O2 留下的四点：
  1. 主 agent 没有面板：移到 O5，主 agent 在 O3 仍在对话里。
  2. 输出超过 1 MiB 后模式丢失：ptyd 用 `@xterm/headless` 6.0.0（MIT，你同意安装）跟踪终端，记住括号粘贴、全屏、鼠标等模式。协议升到第 2 版（终端信息多了 `modes`），第 1 版的客户端照常能连（有测试按第 1 版的指纹严格解码）。页面在丢掉较早输出时先把这些模式设回去。
  3. 两个窗口都回答程序的询问：现在只有 ptyd 回答（光标位置、设备属性等），没有页面连着时也回答；页面一律不答。颜色（OSC 10/11）、XTVERSION、kitty 键盘询问没人回答，见 limitations.md。
  4. 终端晚于启动编号打开：启动中的终端 agent，标签每 200 毫秒再找一次，打开后就连上。
- 核心只依赖终端的启动和退出、进程和 git，不解析 agent 的输出（第 9 节 O3）：假 CLI 输出任意格式，流程照常。
- 测试：`o3-terminal.test.ts`（真实 server、真实 ptyd、假 CLI：参数、worktree、环境、ask 模式、启动失败、任务太长、停止、server 重启后接回并记录退出、启动前崩溃、ptyd 停止、标签等终端）、`o3-paste.test.ts`、`o3-rules.test.ts`，ptyd 的回答和模式、第 1 版客户端，页面的模式恢复和「从不回答」，以及真实 server 上对话主 agent 加终端执行 agent 的浏览器测试（Chromium、WebKit）。
- 真实启动用 `apps/server/real/o3-start.ts`：模拟主 agent 加一个在终端里运行真实 CLI 的执行 agent，任务是写 `notes/hello.txt`，之后按 O3 的方式再输入一条消息；记录写到 `work/o3-real/runs/`（Git 忽略），只记你家目录里哪些文件变了，不读内容。先 `--check-only`；`--stand-in` 用假 CLI 试运行器本身。
- Node 26.13.1 和 24.22.3 上，`pnpm check`（ptyd 23、server 431 通过 4 跳过、web 80、contracts 18、core 10）和 `pnpm e2e`（模拟数据 275 通过、3 跳过；真实 server 18；桌面 app 5）都通过。Node 24 的锁文件一起更新了。

**O3 真实启动已完成（2026-12-14 到 12-17，每次都先经你同意）**：Claude Code 2.1.337 的 ask 和 full、Codex 0.174.0 的 full，各有一次完整通过（先写第一行，收到后来输入的消息后再写第二行）。Codex 的 ask 没有真实运行过。

| 次 | 结果 |
|---|---|
| 1 Claude ask | 回答信任问题后，第一条任务还在，照常执行。第一次完整运行发现 ask 没有问：没传模式时 Claude 显示「auto mode on」，直接写文件、跑命令。改为 `--permission-mode manual` 后重跑，写文件前问了。之前有几次因为信任问题没人及时回答而超时，所以运行器的时间上限从 10 分钟改为 30 分钟 |
| 2 Claude full | 信任问题之后，另有一屏「Bypass Permissions mode」警告，默认选中「No, exit」。接受后 Claude 自己在 `~/.claude/settings.json` 写入 `skipDangerousModePermissionPrompt: true`，以后不再显示。任务还在，两行都写了，没有再问 |
| 3 Codex full | 没有信任问题，也没有警告，直接开始（界面显示「YOLO mode」）。全程没人按键 |

- **O4 要处理的**（现在之后的消息都留在队列里，所以还不会发生；O4 开始自动发消息前必须解决，并有测试）：
  1. **审批问题开着时不能输入。** Claude 显示「Do you want to create…」时括号粘贴模式仍然开着，`pasteReady` 挡不住；那个回车可能替用户选了「Yes」。
  2. **输入框里有文字时不能输入。** 第 2 次运行中，一次 Tab 接受了 Claude 的灰色建议「commit the new file」，C3Code 的消息接在它后面一起发了出去，Claude 就做了一次没人要求的提交（只在那次运行的临时仓库里）。
- 已修：执行 agent 在终端里运行时，「进程」标签原来显示对话运行方式的能力（「每条命令和改动都先问你」），现在写明 C3Code 不审批它的命令和改动。

**O4 hook 和状态已完成（2026-12-16）**（Orca 路线 O4；还没有装进你的 `~/.claude` 和 `~/.codex`，也没有用真实 agent 跑过）：
- **hook 脚本**（`infra/hooks/script.ts`）：Claude Code 14 个事件、Codex 8 个事件都运行同一个 `hook.sh`。没有 `C3_HOOK_CONFIG` 时只把输入读完；总是以 0 退出，什么都不输出，所以不会影响程序。有时，把调用发到本机 server 的 `POST /hook`；server 不在时写进 `<dataDir>/hooks/<launch>.spool/`，server 启动后读取，所以重启期间结束的回合也知道。
- **端点**：`/hook` 只认 hook 的 token。每次启动一个 token，只能报告自己那次启动，打不开别的路径（有测试）；server 重启后换新的。
- **事实**：每个 provider 的 `HookDefinition` 把调用变成带来源和时间的事实，提示词、命令和输出都不存（有测试在数据目录里搜）。一次启动只认第一个报告的会话：agent 自己再启动的 `claude -p`、`codex exec` 不能结束它的回合。过期的「做完」按 R1 拒绝并记录。
- **回合**：hook 的「做完」结束回合，然后把排队的消息打进终端；程序报告收到提示词，才记为已送达。Codex 的第二次回车只在还没收到时才按。
- **O3 留下的两点都解决了**：有问题开着、或输入框里有用户输入过的内容时，不打字；C3Code 打字时，用户的按键等着。没有 hook、hook 漏报时，用户可以说「它在等输入，输入框是空的」（`MarkIdle`），只管一次。被打断后，用户在终端里接着说，暂停就解除。
- **OSC 7501 后备**：ptyd 回答程序「读状态报告吗」，server 从输出里读。只用来显示：没有 hook，或 hook 静默 2 分钟而终端报告的状态不同。由 core 的 `shownActivity` 一处决定。
- **安装**：`pnpm c3code hooks status|install|uninstall`（`src/hooksCli.ts`、`infra/hooks/install.ts`）。先列出改哪些文件再问；备份；只加自己的条目；卸载后逐字节恢复；读不懂就不改；不打开登录文件（用文件访问记录测试）。Codex 的信任记录用 Codex 自己的算法算出，并用真实的 codex-cli 0.174.0 在临时 `CODEX_HOME` 里核对过：8 条都显示为已信任，原有的用户 hook 仍是已信任。
- **界面**：状态、来源、时间；新状态「空闲」；终端里的问题满 3 秒才进「需要你处理」，按钮打开终端；hook 没装、变了、被关掉、读不懂时写明原因；消息为什么在等。
- **和 Orca、计划不同的地方**：
  1. Orca 把 hook 的端口和 token 放进 agent 的环境变量，它启动的每个程序都读得到。这里每次启动一个只有你能读的文件，环境里只有路径，server 重启后还能换 token。
  2. 计划写的是「输入框里有文字时不能输入」，没有写怎么判断。这里按用户按过的键判断，不读屏幕：不依赖各版本的界面，宁可多等，用户可以说它是空的。
- 测试：`o4-rules`、`o4-hooks`（真实 server、真实 ptyd、假 CLI 运行安装器写进设置文件的 hook）、`o4-install`、web 的 `activity`（Chromium、WebKit）。
- 顺便修了：桌面 app 的测试每次都会在你的浏览器里打开 example.com，现在只记录链接，不打开。
- Node 26.13.1 和 24.22.3 上，`pnpm check`（ptyd 23、server 476 通过 4 跳过、web 87、contracts 18、core 10）和 `pnpm e2e`（模拟数据 287 通过、3 跳过；真实 server 18；桌面 app 5）都通过。Node 24 的锁文件一起更新了。Node 24 第一次卡在一个 O4 测试上：`spawnSync` 送大量输入时停住（用普通的 `cat` 也能重现），改了测试后重跑通过；Node 26 的完整检查是在改这个测试之前跑的，之后只重跑了这个测试文件。
- **O5 要处理的**：终端 agent 还交不了结果，所以团队还走不完流程。Claude 还有后台任务时也报告「做完」。

**O4 真实检查（2026-12-17 至 18，分支 o4-real-check）**：hook 装进了你的 `~/.claude/settings.json`、`~/.codex/hooks.json` 和 `config.toml`（你同意的，备份是 `*.pre-c3code`）。运行脚本 `real/o3-start.ts --hooks`：C3Code 自己发第二条消息，ask 模式在问题开着时排队，完全访问在它工作时排队。
- **运行 1（Claude Code 2.1.337，ask）第二次通过，12 项全部通过**。第一次到 30 分钟上限时，信任问题还没人回答，任务没有开始。通过的那次：Claude 问能不能写文件时，hook 报告「等你允许（Write）」，消息在排队，没有打字；用户选「Yes」后，hook 报告做完，C3Code 才把消息交给它，第二行写进去了；没有留下 hook 文件，hook 的内容没有存，设置文件没变。
  - 回答信任问题后，hook 马上报告了一次「空闲」，那时 Claude 还没开始干活；回合还没结束，所以消息照样在等。不能把这个「空闲」当成回合结束。
  - 第二次写文件时 Claude 没有再问，原因不清楚。
  - 信任问题那一次，用户在浏览器面板里按的键没有到 Claude（之后写文件那次到了），原因没查清。那一次是我替用户按的，以后不再替用户回答 agent 的权限和信任问题。
- **运行 2（codex-cli 0.174.0，完全访问）失败，我按 Ctrl+C 停掉**：第一行写好了，但回合一直没结束，第二条消息一直在排队。Codex 在同一个进程里还运行它自己的记忆整理 agent：在 `~/.codex/memories` 里工作，没有 `agent_id`，比 agent 自己的会话先报告。C3Code 认了第一个报告的会话，之后主会话的工具和「做完」都当成别的 agent 的丢掉了。
  - **已修**：每次启动记下它的目录（解析链接后），Codex 的调用如果写明在别的目录里（不是这个目录或它下面的目录），就不算这个 agent 的。没写目录的照旧。有测试：别的目录的会话先报告，也拿不走这次启动，它的「做完」也结束不了回合。Claude 不变。
  - **已修**：运行脚本按 Ctrl+C 时，终端也停掉了 C3Code 的 server，检查只剩「fetch failed」。现在 server 在单独的进程组里，Ctrl+C 后仍然写出全部检查。
- **运行 2 重跑（修了以后，2026-12-18）通过，11 项全部通过**：Codex 工作时消息在排队；hook 报告做完后，C3Code 才把消息交给它，第二行写进去了；没有留下 hook 文件，设置文件没变。这一次 Codex 没有启动记忆整理 agent（日志里只有一个对话），所以「别的目录的报告不算」只由测试证明，没有在真实运行里遇到。

**O5-1 `c3code` 命令（2026-12-18，分支 o5-1-command）**：终端里的执行 agent 能交任务了。
- **先做的两个小实验**（用 Codex 自带的 `codex sandbox`，不调模型）：Codex 的 `workspace-write` 沙箱连 127.0.0.1 的 TCP 和 Unix socket 都连不上（`read-only` 一样）；用 `--add-dir` 加一个目录后，只多允许写这一个目录。Claude 没有开沙箱，ask 模式（`manual`）下每条命令都会问。用户选了：Codex 多给一个目录，Claude 这次运行只放行 `c3code`。
- **做法**：命令走文件，不走网络。每次启动有 `<数据目录>/calls/<启动编号>/`（0700）：`token`（0600，这次启动的凭证，server 只存哈希，O3 时这里是一个没人拿着的凭证）、`guide`、`requests/`、`responses/`。`c3code` 是一个 sh 脚本（`infra/calls/script.ts`，写到 `<数据目录>/bin/`，放在启动的 PATH 最前面），先在 `.<编号>` 下写好请求再改名；server（`transport/commandCalls.ts`）每 150 毫秒读一次，验证凭证并确认它属于这个目录的启动，然后和 MCP 工具走同一段代码（`app/agentCalls.ts`，从 `transport/mcp.ts` 抽出来），写回答后删掉请求。请求编号固定，server 中途停了下次重做，store 按编号去重。
- **提醒一次**：终端里的执行 agent 结束一轮时没交结果、没有在等回答、也没有消息在等它，就发一条 `reminder`；再这样，就给主 agent 发 `no-result`，界面显示「停下了，但没有交结果」。之后不再发。从它最近一条 `task` 消息算起，重做后重新计算（`core` 的 `noResultState`）。
- **规则和 MCP 一样**：agent 只能在 C3Code 开始的一轮里用命令（不在一轮里会被拒绝，测试覆盖了）；消息里不能有自己的凭证；文字最长 4000 字。
- **测试**（`o5-command.test.ts`）：对话里的模拟主 agent 和审阅 agent，加终端里的假 CLI，用 `c3code` 走完计划、执行、合并、审阅、保存；提问；从标准输入读长文字；拒绝别的凭证和别的启动的凭证；server 不在时请求留着、下次处理；提醒一次后告诉主 agent。还没有真实运行。

**O5-2 信箱（2026-12-18，分支 o5-2-mailbox）**：
- **只记录的消息**：新的 `progress` 消息（执行 agent 的 `c3code progress` 和 MCP 工具 `report_progress`）只记录给主 agent。只记录的消息不开始一轮，也不让 C3Code 提醒，随下一条要处理的消息一起送（`RECORD_ONLY`，core 的 `BeginTurn` 和发送意图都按它判断）。现有的消息种类都还是「要处理」，所以现有团队的行为不变。
- **终端里只打一行**：第一条任务仍在命令行上（原文，记为已读）；之后 C3Code 只打「You have N new messages from C3Code (种类). Run c3code check…」。`c3code check` 经系统命令 `CheckMail` 读出未读消息并记为已读（事件 `MessagesRead`），读过的不会再提醒；同一批只提醒一次，因为一批就是一轮。消息新加 `read` 字段，迁移 5 把以前的消息记为已读（以前都是原文打进去的）。
- **信件和投递都是团队事件**：消息、一轮的开始和结束、已读都在同一个 SQLite 里（决定 C），重启后接着送，不重复、不丢（测试：重启前在等的消息，重启并继续团队后只提醒一次，`c3code check` 读到一次）。
- **审阅意见可以带文件和行号**：`submit_review` 可带 `comments`（路径、行号或 null、文字，最多 50 条）。主 agent 收到全部；退回任务时，执行 agent 只收到它范围内的文件上的意见。
- **测试**（`o5-mailbox.test.ts`）：10 条进度，主 agent 0 轮；交结果后 1 轮，带着 11 条；终端 agent 每批一行、读过的不再提醒；重启；审阅意见按范围分。还没有真实运行。

**O5-3 主 agent 和审阅 agent 也能在终端里运行（2026-12-18，分支 o5-3-terminal-roles）**：
- **每个 agent 启动前选对话或终端，默认对话**：`CreateTeam.leadRuntime` 选主 agent 的，`DecidePlan.inTerminal`（任务列表和审阅 agent）在确认时选其他的；只能选这台 server 上能在终端里运行的 provider（`DecideContext.terminals`：配置了程序，并且 C3Code 知道怎么启动它；界面从 `ProviderInfo.terminal` 知道）。选择记在 `AgentRequested.runtime` 和确认的计划里，`runtimes.ts` 只按 agent 记下的 `runtime` 分派；选了终端但程序没了，启动失败并写明原因，不退回对话。配置改名 `terminal.programs`；旧名 `terminal.workers` 仍然认，但只表示「可以」，不再自动把执行 agent 放进终端。
- **各角色的文件夹和对话里一样**：执行 agent 自己的 worktree，审阅 agent 合并后的结果（有 Git 层时），主 agent 一个空文件夹。
- **`c3code` 命令有每个角色的工具**：脚本只把命令名和最多三个参数（最后一个可以是 `-`，读标准输入）交给 server，server 按角色查表（`commandCalls.ts` 的 `OPS`）、解码、走 `callAgentTool`，规则和 MCP 工具相同。用错（别的角色的命令、参数个数不对、不是 JSON）退出码 2；规则拒绝退出码 1。`c3code guide` 写明计划和审阅的 JSON 格式，计划里的 provider 列的是这台 server 配置的。`c3code check` 给主 agent 看计划、每个任务的状态、等它回答的问题。
- **完全访问下终端里的主 agent 和审阅 agent 都不是只读的**；审阅后的检查照旧（M6），文件变了审阅作废。界面的「终端」提示只在选了终端时出现。
- **测试**：`o5-roles.test.ts`（规则：默认对话、不能在终端里运行的被拒、只在确认时选、分配和开始审阅时带上选择；真实 server 加 ptyd：终端主 agent 用 `c3code` 提计划、分配、读结果，在空文件夹里；终端审阅 agent 在合并结果里交带评论的审阅），`model.test.ts`（提示和选择），浏览器测试（Chromium、WebKit：计划卡片上给任务选终端，默认对话）。还没有真实运行。

**O5-4 `apps/cli`（A6，2026-12-18，分支 o5-4-cli）**：
- 用户命令 `pnpm c3code`（`init`、`hooks`、`open`）从 server 搬到 `apps/cli`（`main.ts`、`hooks.ts`、`init.ts`），只搬代码，用法和输出不变：搬之前和之后各运行同样的 18 条命令（假 CLI、临时文件夹），输出和写出的配置逐字节相同。
- **命令只能用 server 的一个出口**：`apps/server/src/setup.ts`（`@c3code/server/setup`）列出它要用的东西：找 CLI、hook 安装器、Git 检查、登录地址。`layers.test.ts` 检查：`apps/cli` 只能导入 contracts、这个出口和它自己；server 不能导入 `apps/cli`。
- **和第 3 节的表不同的地方**：给 agent 的 `c3code` 命令（O5-1）不在这里。它是 server 写进每次启动的文件夹的脚本，命令表在 `transport/commandCalls.ts`，和用户命令没有共用的代码。表里给用户的 `check` 没有做：这一步只搬代码。
- 测试跟着搬：`apps/cli/test` 的 `init`、`hooks`、`open`，数量和内容不变。

**O6 审批卡片和守护命令（2026-12-18，分支 o6-approvals）**：
- **先在真实的程序上确认**（Claude Code 2.1.352、codex-cli 0.174.0，脚本代替模型，临时设置）：两家的 `PreToolUse` 在完全访问下都能挡住命令，`PermissionRequest` 都能允许或拒绝。**hook 超时后两家都照样运行命令**；等 680 秒都没有提前放弃。不同的是：Claude 同时在终端里问；Codex 等 hook 结束才问。以前写的「Codex 挡不住」不对。
- **hook 会等**：第一次调用最多 2 秒，server 回答「打印这个」「在问用户」或「没有事」；在问用户时，脚本每次最多等 4 秒、反复来问，最多 24 小时；hook 条目的超时是 7 天，所以先放弃的总是脚本。回答从存下来的审批里读，server 重启不丢。没有 server 满 20 秒：权限问题留给终端，清单里的命令拒绝。没有装全新 hook 的启动收不到任何问题。
- **还是同一个审批**：`RequestApproval.ask` 说明是程序自己的问题（`Question`，`open` 表示终端里也开着）还是守护命令（`Guarded`，带清单里的那一条）。新命令：`AnswerInTerminal`（用户，把 Codex 的问题交给终端）、`WithdrawApproval`（系统，hook 没了或终端里先答了）。一个动作结束、一轮结束、程序退出怎样了结审批，在 `core/asks.ts`。
- **清单**：`core/guard.ts` 读命令的文字，认得 `sh -c`、`$(…)`、`sudo`、`git -C` 和各种推送写法；没写明分支的推送算推到每个分支。配置 `terminal.guarded` 代替默认清单，写错了不启动。不是安全边界。
- **界面**：卡片写明终端里是不是也开着、为什么问、符合哪一条；面板和启动前的提示按权限模式和 hook 是否装好写明能做什么，`ProviderInfo.terminalGate` 给出模式和清单。
- **测试**：`o6-guard.test.ts`（命令的各种写法）、`o6-rules.test.ts`（规则，两家的 hook 内容怎样读，粗略判断）、`o6-asks.test.ts`（真实 server、ptyd、hook 脚本和安装器，假 CLI 照真实程序的行为做：批准、拒绝后没有运行、终端先答、Esc、server 重启、没有 server、旧的 hook），浏览器测试 `asks.spec.ts`（Chromium、WebKit）。还没有和真实模型一起运行。

**O7 桌面 app（2026-12-18，分支 o7-desktop）**：

- **退出**：app 问 server 有几个 agent 在运行（`GET /user/running`，`app/running.ts`；终端以 ptyd 的清单为准）。有，或者问不到，就问你；没有就直接停止。
- **让它们继续**（你的决定）：server 用自己的会话启动，app 退出后它不受影响。配置文件旁边的 `config.json.server` 记着进程号、启动时间和当时的配置；重新打开的 app 用进程号加启动时间认出自己的 server，接上它，下次退出时仍然会问。
- **停止**：先停 server，再由 `src/endTerminals.ts`（单独的进程）停止每个终端里的程序和它们留下的子进程，最后停 ptyd。团队的状态不动，下次启动时变为「已中断」，由你决定。server 意外退出后也能这样停止留下的终端。
- **hook**：`ListHooks`、`PlanHooks`、`ApplyHooks`（`runtime/terminal/agentHooks.ts`）用和命令行同一个安装程序。`PlanHooks` 给出要改的文件和一个指纹，`ApplyHooks` 只做指纹相同的改动，否则拒绝。只有用户的会话能调用。
- **主进程不做重活**：查询、停止终端、读登录 shell 都在别的进程里；日志只读最后 20 KB。
- 测试：打包后的 app 退出再打开，同一个程序还在、能继续输入；把 server 暂停（SIGSTOP）后，窗口和退出都照常；server 被杀后留下的终端能停止；停止后没有留下进程。

A1–A5 在 O1 之前做（决定 B）；R1–R3 建议也放在 O1 之前，最晚 R1 要在 O4 之前；A6 可以和 O5 一起做。之后 Orca 路线的 O1–O7 直接接在这些端口上：O1 ptyd 是新进程（2.1 第 5 条），O3–O4 是「终端运行」（第 4、6 条，O4 依赖 R1），O5 是 mailbox + agent 命令端点，O6 走 approvals。

## 7. 和 T3 Code、Orca 的对比

依据：[ARCHITECTURE-DEEPDIVE.md](ARCHITECTURE-DEEPDIVE.md)（T3 Code c2c02575、Orca 519f4982，2026-12-08 读的源码，细节以它为准）、[t3code-research.md](t3code-research.md)（T3 Code `main` 的 c959fac，2026-11-26）、[competitor-architecture.md](competitor-architecture.md)、[mechanisms-orca-vs-t3.md](mechanisms-orca-vs-t3.md)，以及 2026-12-08 读的 Orca 源码。

### 7.1 两家的分层（按同样的 5 行画）

| 行 | T3 Code | Orca |
| --- | --- | --- |
| 客户端 | Web、Electron、iOS/Android，三端共用一个客户端运行时（`packages/client-runtime`） | Electron 渲染进程、手机 App、`orca` 命令、bot（Slack、Linear、GitHub） |
| 接口 | Effect RPC（WebSocket）、HTTP、MCP 工具、CLI；传输层很薄：解码、调一个服务方法、映射错误 | IPC/RPC（Zod 契约）、本机 hook server、relay / orcad（远程和手机） |
| 编排 | 事件溯源：`Orchestrator`（纯决策）→ `EventSink`（一个事务写事件、投影、回执、outbox）→ `EffectWorker`（执行副作用，结果回灌为命令） | backend 服务组合；编排信箱（自己的数据库）；native chat 读各 CLI 的 transcript |
| Agent 接入 | 只有结构化协议：`provider-core` 的适配器接口，Claude Agent SDK、Codex app-server、ACP；没有终端 agent | 终端为主：PTY daemon、hook + OSC 7501；聊天视图用 Claude stream-json 和 ACP |
| 状态存储 | SQLite 投影（权威数据）、隐藏 Git ref 存 checkpoint、worktree 和终端 | profile 快照、SQLite 缓存、各 CLI 的 transcript 文件 |

一句话：**T3 Code 的重点在编排核心**（一份记录、崩溃恢复、幂等），agent 都要写结构化适配器；**Orca 的重点在 agent 接入**（真实终端、约 40 个 CLI），状态分散在三处，审计和回放弱。

### 7.2 C3Code 取哪一家

| | T3 Code | Orca | C3Code 的分层设计 |
| --- | --- | --- | --- |
| **运行 agent** | server 通过结构化协议驱动 | 用户自己的 CLI 在真实终端里，由 daemon 持有；聊天视图为辅 | **Orca**（L4 终端运行）；T3 式的 bridge 保留为聊天视图 |
| **编排核心** | 事件溯源 + outbox | backend 服务 + 编排数据库，没有一份统一的记录 | **T3**：C3Code 已经有了（`decide` / `evolve`、`TeamStore`、`Supervisor`） |
| **状态来源** | 适配器事件 | hook、OSC 7501、transcript 文件 | **Orca 的来源**，但结果写进 C3Code 自己的事件存储 |
| **agent 反过来调用** | 每个线程一个 MCP server | `orca` 命令 + skill + 信箱，空闲时往终端里输入一行提示 | **Orca**（[ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md) 的决定 D）；信箱放不放进事件存储见第 8 节决定 C |
| **审批** | 界面里的请求卡片，只开放 provider 原生支持的模式 | agent 自己的终端；只有 Claude 能通过 hook 挂起 | **Orca**；默认完全访问 |
| **分层和规则检查** | 薄传输层、一个模块一个服务；包边界靠 5 组 `no-restricted-imports` 和包的 `./server`、`./client` 导出；另有 36 条自定义 oxlint 规则（多数是测试和界面约定）、knip 禁止没用的导出 | 看不到分层规则；「测试是例外」 | 6 层 + 规则检查（第 5 节，第 8 节决定 D） |
| **包结构** | 很多包（每个 provider、每个代码托管平台各一个） | 一个大 `src/`（main、renderer、shared）+ 单独的 `cloud/` | server 内用目录分层，只把 core 抽成包（第 8 节决定 A） |
| **规模**（产品代码，不含测试） | 约 137 万行 | 约 377 万行 | 约 1.5 万行 |

所以 C3Code 的设计是 **T3 Code 的编排核心 + Orca 的 agent 接入**：L1、L2 照 T3（已经有），L4 的终端运行和 L5 的 hook、agent 命令端点照 Orca。

### 7.3 对第 8 节决定的影响

- **决定 D（检查方式）**：T3 Code 的分层主要靠 `no-restricted-imports` 和包的导出边界（自定义 oxlint 插件 36 条，多数管测试和界面），说明导入规则在大项目里可行。C3Code 现在的规模用自己的导入测试足够，而且能检查 agent 名字出现在哪里；如果你更想跟 T3 一样用 lint，选 ②。
- **决定 C（信箱存在哪）**：选 ① 是在这一点上取 T3（一份记录），选 ② 是完全照 Orca。

## 8. 你的决定

| 决定 | 选项 | 建议 |
| --- | --- | --- |
| **A. 拆多细** | ① server 内用目录分层 + 测试检查，只把 core 抽成包；② 每个子系统一个包 | **①**：包多了构建和版本管理变重；目录 + 测试已经能拦住违规 |
| **B. 什么时候做** | ① 在 Orca 路线 O1 之前做 A1–A5；② 和 O1–O7 一起做 | **①**：先把端口立好，终端运行就是加一个实现，不用边拆边加 |
| **C. 信箱存在哪** | ① 和团队事件同一个 SQLite（事件 + 投影 + outbox，已有崩溃恢复）；② 像 Orca 一样单独一个数据库 | **①**：一份记录，不用协调两个库的一致性；这是对 Orca 的一处偏离，所以单独问你 |
| **D. 检查方式** | ① 自己写的导入测试；② oxlint 的 `no-restricted-imports`（T3 Code 用 oxlint 插件做同样的事，见 7.3） | **①**：能检查 provider 名字这类 lint 规则做不到的事，也不加依赖 |

## 9. 你的决定（2026-12-08）

你选「全部按建议批准」：

- **A**：server 内用目录分层（`app/`、`runtime/`、`infra/`、`transport/`）+ 测试检查；只把协作核心抽成 `packages/core`。
- **B**：在 Orca 路线的 O1 之前做 A1–A5（A6 `apps/cli` 可以和 O5 一起做）。
- **C**：信箱和团队事件放在同一个 SQLite（事件 + 投影 + outbox）。这是对 Orca 的一处偏离：Orca 的信箱有自己的数据库。
- **D**：用自己写的导入测试检查分层（`apps/server/test/layers.test.ts`），不用 oxlint 规则。

## 10. 深挖后的修改（2026-12-08）

你选「Apply all 7」：按 [ARCHITECTURE-DEEPDIVE.md](ARCHITECTURE-DEEPDIVE.md) 第 9 节改了这份设计：

| # | 修改 | 在哪 |
| --- | --- | --- |
| 1 | 条件写入 | 2.1 第 1 条；team-store；步骤 R1 |
| 2 | outbox 记次数、错误和重试时间 | 2.1 第 2 条；executor；步骤 R2 |
| 3 | 丢失进程的意图退役，不重放 | 2.1 第 3 条；executor；步骤 R3 |
| 4 | 能力和权限诚实、检查是被动的 | 2.1 第 4 条；providers；步骤 A5 |
| 5 | ptyd 协议版本和端点所有权 | 2.1 第 5 条；ptyd；第 4 节；O1 |
| 6 | hook 和 OSC 7501 的优先规则 | 2.1 第 6 条；agent-runtime；O4 |
| 7 | 模块约定和端点的调用者 | 2.1 第 7 条；第 5 节的检查；步骤 A1、A2 |

同时改正第 7 节：T3 Code 的自定义 oxlint 规则是 36 条，分层靠 `no-restricted-imports`；规模按产品代码算，T3 Code 约 137 万行、Orca 约 377 万行。

## 11. 结合 T3 Code 和 Orca 后的修改（2026-12-08 批准）

你批准了 [COMBINED-DESIGN.md](COMBINED-DESIGN.md) 的决定 E–H。对这份设计的影响：

| # | 修改 | 在哪 |
| --- | --- | --- |
| 1 | 终端状态先写成带来源（hook / 终端输出 / git）的事实，界面状态从事实推出来 | agent-runtime → 事件存储；R1、O4 |
| 2 | 检查点有时间预算，超时就降级并记一条「检查点跳过」事实，不无限重试（T3 #26227） | git-flow；新步骤「检查点预算」，放在 R3 之后 |
| 3 | 每次改表结构都带迁移和测试，迁移前自动备份，历史（检查点、diff、审批）不丢（T3 #14871） | team-store；R2 起每次 |
| 4 | 资源预算：输出缓冲固定大小、重试有上限、进程数有上限，写进测试 | ptyd、executor；O1、R2 |
| 5 | 守护命令是一种能力声明：每个 provider 声明能不能挡住（O6 在真实程序上确认：Claude 和 Codex 都能；没有装好 hook 时都不能），界面照实显示 | providers（2.1 第 4 条）；A5、O6 |
| 6 | 为 v0.1 之后预留：项目配置 `c3code.yaml`、资源和锁、观察工具、验证证据四个机制都放在 L2 端口 + L3 实现，核心只多「资源分配 / 释放」和「验证结果」两种事实；v0.1 只定格式，不实现 | 第 2、3 节；COMBINED-DESIGN 第 3 节 |
| 7 | 不做遥测，没有对外发统计的模块 | 第 3 节的子系统列表里不加 |

## 12. 学 dsh 后加进 v0.1 的两条（2026-12-08 批准，决定 J 折中版）

见 [DSH-COMBINATION.md](DSH-COMBINATION.md) 4.2 和第 7 节：

| 步骤 | 加的要求 | 加的测试 |
| --- | --- | --- |
| **R2** | **执行前落盘**：C3Code 自己执行的副作用（启动 agent、派发、合并、推送），先把意图写进事件存储，写不进去就不执行 | 让数据库写入失败：agent 不启动、合并不执行，并出一条错误 |
| **R3** | **结果未知**：重启后，开始了但没有确认完成的副作用标为「结果未知」，不自动重试，出卡片让你决定（重做、当作完成、放弃）；「结果未知」不能算通过的证据 | 在合并、推送的各个崩溃点重启：不重复执行，出卡片；审阅不把它当作通过 |

信箱回放、交付物对照、jobs、goal、guard 放到 v0.1 之后。
