# C3Code 的分层子系统架构：现状和设计

> 日期：2026-12-08。状态：**草稿，等你批准**（第 7 节的决定）。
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

## 3. 子系统

| 子系统 | 层 | 负责 | 现在的代码 → 以后的位置 |
| --- | --- | --- | --- |
| **contracts** | L0 | 所有 schema 和协议 | `packages/contracts`（不变）；加 hook 事件、agent 命令、ptyd 协议 |
| **core** | L1 | 协作规则；加信箱规则（Orca 路线） | `apps/server/src/domain` → `packages/core` |
| **team-store** | L2 | 一个事务存事件、投影、回执、意图；启动时重建并核对 | `TeamStore.ts`、`store/*` → `server/src/app/store` |
| **executor** | L2 | 按顺序执行 outbox 意图，先记录再执行，崩溃恢复 | `supervisor/Supervisor.ts`、`outbox/runOutbox.ts` → `app/executor` |
| **approvals** | L2 | 审批的等待、回答、超时 | `approvals/answer.ts` → `app/approvals` |
| **git-flow** | L2 | 范围检查、合并、冲突、保存分支（通过 `GitPort`） | `outbox/gitSteps.ts`、`checkScope.ts` 拆开 → `app/git-flow` |
| **mailbox**（新） | L2 | 信箱投递：agent 空闲时送一行提示，送不了就留着（同 Orca） | 新：`app/mailbox` |
| **agent-runtime** | L4 | `AgentRuntime` 的两种实现：终端、聊天 | `supervisor/launches.ts`、`runtime.ts`、`adapters.ts`、`realAdapters.ts`、`acpAdapter.ts`、`adapterKit.ts`、`prompts.ts` → `runtime/terminal`、`runtime/chat` |
| **providers** | L4 | 每个 agent 一份定义；第一版 Claude、Codex（决定 C），之后 dsh、Antigravity | `dsh.ts`、`tested.ts`、`init.ts` 的探测部分 → `runtime/providers/{claude,codex,dsh}` |
| **bridges** | L4（独立进程） | 聊天视图用的 bridge | `apps/server/agents` → `apps/bridges`（不变的协议） |
| **infra** | L3 | git runner、processes、shellEnv、providerSecrets、security files、proxy、hook 文件安装 | `git/*`、`processes.ts`、`shellEnv.ts`、`providerSecrets.ts`、`proxy.ts`、`outsideCheck.ts` → `server/src/infra` |
| **transport** | L5 | RPC、HTTP、登录、hook 端点、agent 命令端点；MCP 在换完前保留 | `transport/*`、`http.ts`、`security/Security.ts` → `server/src/transport` |
| **ptyd**（新） | 独立进程 | 持有所有终端；server、app 重启不影响 | 新：`apps/ptyd`（node-pty） |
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

- 每条线都是 L0 里定义的协议，有版本号；不兼容时拒绝连接，不猜。
- ptyd 不知道团队和任务，只管终端；它重启时 server 把 agent 标为「已断开」，不自动重开。
- 聊天视图走现有的 bridge（stdin/stdout JSON 行），和终端视图实现同一个 `AgentRuntime`。

## 5. 规则怎样检查

在 `apps/server/test/layers.test.ts` 加一个测试（不加新依赖）：读每个源文件的导入，按第 2 节的表检查：

- `core` 只能导入 `contracts` 和 `effect`；
- `app` 不能导入 `runtime`、`infra`、`transport`；
- `infra` 不能导入 `runtime`、`transport`；`runtime` 不能导入 `transport`；
- `src` 不能导入 `test`、`sim`；
- provider 的名字（`claude`、`codex`、`dsh` …）只能出现在 `runtime/providers` 和组装根。

迁移期间，现有的违规列成「已知例外」，每一步删掉几条；例外清单变长时测试失败。

## 6. 迁移步骤

每一步只搬代码、换导入，不改行为；每一步结束时 `pnpm check` 和 `pnpm e2e` 在 Node 26 和 24 上都通过。

| 步骤 | 内容 |
| --- | --- |
| **A1 目录和检查** | server 的 `src` 分成 `app/`、`runtime/`、`infra/`、`transport/`；加第 5 节的测试，现有违规列为例外 |
| **A2 切断 app → transport** | 在 L2 定义 `AgentChannel` 端口（现在由 MCP 实现）；supervisor 不再导入 `http.ts` |
| **A3 拆 executor 和 git-flow** | `gitSteps.ts` 拆成 git-flow（只用 `GitPort`、`ProcessPort`）；executor 不再被 outbox 反向导入 |
| **A4 抽出 core** | `domain` → `packages/core`；replay 移进 `test/` |
| **A5 `AgentRuntime` 端口** | 现有 adapter 和 bridge 变成「聊天运行」，provider 定义集中到 `runtime/providers` |
| **A6 `apps/cli`** | 用户命令搬出 server |

之后 Orca 路线的 O1–O7 直接接在这些端口上：O1 ptyd 是新进程，O3–O4 是「终端运行」，O5 是 mailbox + agent 命令端点，O6 走 approvals。

## 7. 你的决定

| 决定 | 选项 | 建议 |
| --- | --- | --- |
| **A. 拆多细** | ① server 内用目录分层 + 测试检查，只把 core 抽成包；② 每个子系统一个包 | **①**：包多了构建和版本管理变重；目录 + 测试已经能拦住违规 |
| **B. 什么时候做** | ① 在 Orca 路线 O1 之前做 A1–A5；② 和 O1–O7 一起做 | **①**：先把端口立好，终端运行就是加一个实现，不用边拆边加 |
| **C. 信箱存在哪** | ① 和团队事件同一个 SQLite（事件 + 投影 + outbox，已有崩溃恢复）；② 像 Orca 一样单独一个数据库 | **①**：一份记录，不用协调两个库的一致性；这是对 Orca 的一处偏离，所以单独问你 |
| **D. 检查方式** | ① 自己写的导入测试；② oxlint 的 `no-restricted-imports` | **①**：能检查 provider 名字这类 lint 规则做不到的事，也不加依赖 |
