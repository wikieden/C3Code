# T3 Code 调研报告：功能、架构与代码方案

> 调研对象：[pingdotgg/t3code](https://github.com/pingdotgg/t3code)，`main` 分支快照 `c959fac`（2026-11-26）。
> 本地克隆：`work/reference/t3code/`（只读参考，没有安装依赖，也没有运行）。
> 资料来源：仓库内 `docs/internals/`（18 篇架构文档）、`docs/user/`（约 60 篇功能文档）、`AGENTS.md`、`SECURITY.md`，以及对核心源码的抽查（编排、Provider 适配器、协议契约、传输、客户端运行时）。
> 代码量（不含生成代码和 `node_modules`）：业务代码约 127 万行 TS/TSX，测试约 94 万行。本报告没有逐个文件通读，只写了核心机制的源码结构。

---

## 1. 一句话定位

T3 Code 自己不做 Agent 框架（harness），而是**驱动用户机器上已经装好并登录的 coding agent**（Claude Code、Codex、Cursor、OpenCode、Grok、Antigravity、Kiro、Pi、Muse、fx，以及任何 ACP agent），把它们统一到一个界面里。界面有桌面、Web 和手机三端，用户自带订阅，T3 Code 不转卖 token。

核心原则（来自 `AGENTS.md`）：

1. **开源**：MIT，只覆盖代码，不覆盖商标。
2. **性能优先**：掉帧算 bug；WebSocket 传多了、CSS 动画占 GPU、长列表，都按回归处理。
3. **支持远程**：局域网、Tailscale、SSH、T3 Connect（自研隧道）都是一等公民。
4. **多端**：Web（托管的 app.t3.codes 和本地 `t3` 两种形态）、Electron 桌面、React Native 手机。

---

## 2. 功能点全景

### 2.1 线程与对话

| 功能 | 说明 |
| --- | --- |
| 项目（Project） | 指向环境上的一个目录：单仓库、多仓库文件夹或普通文件夹；也能不建项目，直接开 scratch 线程 |
| 线程（Thread） | 每个任务一个线程，Provider 进程退出后线程仍在；可以置顶、排序、加标签、归档 |
| Worktree 线程 | 「New worktree」给线程分配独立的 Git 分支和目录，多个 agent 并行互不干扰；共用 checkout 的线程运行时禁止切分支 |
| Settle / Snooze / Archive | 线程的「已处理 / 稍后提醒 / 归档」三种状态，都能撤回（「不能有单向门」是硬规则） |
| 侧边栏分区（2026-12-10 补） | Pinned、Active、Settled、Snoozed；Working 区（beta，默认开）收起正在运行或在等子 agent、PR 的线程，完成、失败或需要输入时回到 Active。没有找到看板 |
| 自动 settle（2026-12-10 补） | 默认 7 天没有活动，或关联的 PR 合并、关闭后自动 settle；还在工作、有待处理的审批或问题时不会 |
| 线程组 Thread groups（Labs，2026-12-10 补） | 同一目标的线程放在一组，可以跨项目和机器；agent 新开的线程自动进组，委派的子任务不进组 |
| 同一条 prompt 发给多个模型（2026-12-10 补） | 新线程里选多个模型，每个模型各开一个线程和 worktree |
| 侧聊（Side chat） | 在当前线程旁边开一个临时对话 |
| 分叉（Fork） | 从某个点分叉线程；Provider 不支持原生 fork 时，用「可携带上下文交接」兜底 |
| 中途换模型 / 换 Provider | 同一线程里切换，历史按预算选取后交给新会话（portable handoff） |
| 回滚 / 恢复 | 基于 checkpoint 回滚工作区；Provider 不能回滚对话时，在动文件之前就拒绝 |
| 线程搜索、引用 | `@` 引用线程或模型，`#` 引用 PR，可以复制 PR/线程引用 |
| V1 → V2 迁移 | 首次启动 V2 时把 `state.sqlite` 复制成 `statev2.sqlite` 再迁移 |

### 2.2 Composer（输入框）

- 富文本编辑（Tiptap），支持 Markdown、代码块、列表续写。
- 附件：文件、图片、HEIC/TIFF/PDF/Office 预览；附件存在项目工作区**之外**，避免绕过 Provider 沙箱。
- **Agent 工作时发消息**：steer（插进当前 turn）或 queue（排到下一个 turn）；手机离线时也能排队。
- 编辑历史 prompt、回忆已发送的 prompt、prompt 暂存（stash）、引用 assistant 回复、推荐下一条 prompt。
- `/goal`、skills 调用、语音输入（本地或云端转写，经清理后放进草稿）。
- Prompt links：用 URL 打开一个预填好的草稿，可以放在 PR 评论里做「一键修复」。

### 2.3 Provider（Agent 运行时）

- 支持 Claude、Codex、Cursor、Grok Build、Antigravity、OpenCode（1.x/2.x）、Kiro、Pi、Muse Code、fx、ACP Registry、本地 ACP 命令。
- **Provider 实例（instance）**：同一个 driver 可以配多个账号或实例，凭据、会话、模型目录都按实例隔离。
- 模型目录：内置 `model-manifest.json`，离线也能启动，运行时再从远端拉取更新。
- Provider 安装、更新、登录引导：只在能证明安装归属时才自动更新，Nix 这类安装留给用户手动处理。
- 健康检查是被动的：后台探测不会启动 MCP server、运行 hook 或触发登录。
- 用量与额度：token、缓存命中率、估算成本、订阅额度汇总（包括 CLIProxyAPI、自定义 HTTP 额度源）；遇到限额归类为 `usage_limit`，并支持到点自动续跑。

### 2.4 权限模式（Runtime mode）

| 模式 | 行为 |
| --- | --- |
| Supervised | 命令和改文件都要审批 |
| Auto-accept edits | 自动批准文件修改 |
| Auto | 交给 Provider 自带的自动审查 |
| Full access | 不再弹审批 |

关键约束：**只暴露 Provider 原生支持的模式，绝不靠 T3 自动点「同意」来模拟**。Provider 不支持的模式回落到 Supervised。子 agent 的审批会冒泡到父线程。另有「交互模式」（如 plan mode），它和权限模式是两个维度。

### 2.5 Git 与源码托管

- 支持 GitHub、GitLab、Forgejo/Gitea、Bitbucket、Azure DevOps、GitCafe、Cursor Origin、TanStack Source，以及 Linear Issue。
- 克隆、发布仓库，一键 commit、push、开 PR；PR 评审、合并、评论；GitHub stacks（栈式 PR）。
- PR 关注（watch）：CI 状态变化时唤醒线程；拉取 CI 日志、重跑 CI。
- Issue：列出、创建、关联线程、改状态。
- 多仓库项目：一个线程可以读写多个仓库，分别 review、commit、开 PR。
- 安全细节：权限低于 Full access 的 agent 通过内置工具 push 时，如果会触发 `pre-push` 等 hook，必须由人确认（按 hook 内容的摘要审批，每次都问）。

### 2.6 Diff、Checkpoint 与文件

- 每个 turn 的 diff、整条线程的 diff、分支对比、commit 视图。
- 工作区文件浏览和编辑；在 diff 行上写评论，直接发给 agent。
- Checkpoint 用**隐藏的 Git ref**（`refs/t3/...`）保存工作区快照，不往用户分支加 commit。

### 2.7 子 agent 与委派

- **T3 委派的子 agent**：agent 调用 MCP 工具 `delegate_task`，可以指定另一个 Provider 或模型、独立 worktree，甚至另一台已链接的机器。子 agent 有自己的 composer，权限不超过父线程。
- **Provider 原生子 agent**：例如 Claude 的 Task，只读展示，审批冒泡到父线程。
- 父线程 Stop 时一并停止子任务。

### 2.8 自动化

- **定时任务（Scheduled tasks）**：一条 prompt 按定时或 webhook 触发。
- **Workflows（Labs）**：用持久化的 TypeScript 脚本（基于 Effect）把 agent 步骤、代码步骤、定时、webhook、Issue/PR 触发、人工审批串成多阶段流水线。每一步都做 checkpoint，服务器重启后接着跑；放进 `~/.t3/workflows/` 就热加载；配套 `t3 workflow ...` CLI 命令和 `t3-workflows` skill。
- 文本生成模型：线程标题、分支名、commit message、PR 标题和描述、语音转写清理，可以单独配置一个轻量模型（也支持 Ollama 这类 OpenAI 兼容端点）。

### 2.9 工作区工具

| 工具 | 说明 |
| --- | --- |
| 终端 | 在宿主机上跑 PTY（node-pty），重连后保留 scrollback；终端仿真用 libghostty-vt（Rust/Zig 原生） |
| 内置浏览器 | 桌面端的预览浏览器：多 profile、viewport、元素拾取、标注、录屏；agent 可以通过 `preview_*` 工具操控（CDP）；可以从 Chrome、Safari 等导入 cookie；macOS 上能设为默认浏览器 |
| Devices | 在线程旁边串流并操控 iOS 模拟器、Android 模拟器和真机；agent 用 `device_*` 工具驱动 |
| SnapShots | 截取桌面任意窗口，连同应用名、标题和无障碍树一起附到草稿里 |
| 可视化回复 / MCP Apps | agent 输出的自包含 HTML（图表、原型）和交互式 MCP App 在线程里内联渲染 |
| 活动日志 | 工具调用（命令、编辑、搜索）可展开查看，也能隐藏（Zen 模式） |

### 2.10 远程与共享

| 方式 | 说明 |
| --- | --- |
| 局域网或私有网络配对 | `t3 up` 打印一个配对 URL 或二维码 |
| Tailscale | 只负责提供可达的端点，认证仍由环境自己做 |
| 桌面管理的 SSH | 桌面端通过 SSH 在远端启动或复用 server；只关掉自己启动的那个 |
| T3 Connect | 官方隧道服务（Clerk 账号 + Cloudflare 托管隧道）；**relay 不在数据路径上** |
| 托管 Web（app.t3.codes） | 纯客户端，浏览器直连各个环境；配对密钥放在 URL fragment 里，不会发到托管域名 |
| Guest links | 把单个线程分享给没有账号的人：只读实时流；访客发的消息要等主人批准后才执行 |
| Peer links | 环境之间互联，让 A 机器上的 agent 能在 B 机器上开线程；权限只能收窄 |
| Outside agents（MCP） | 外部 agent（终端里的 Claude Code、Codex、ChatGPT 等）通过 OAuth 接入环境的 `/mcp`，可以读写线程 |
| 手机通知 | 推送、iOS Live Activities、桌面小组件 |

### 2.11 设置、安全与运维

- 设置分两层：**设备偏好**（主题、快捷键，存在客户端）和**服务端设置**（Provider、worktree、定时任务），后者可以按项目覆盖。
- `t3.json`：提交到仓库根目录的项目配置，包括项目动作（setup/dev/test 脚本）、worktree 默认值、图标、多仓库设置。会执行命令的配置必须由人逐条批准原文。
- Secrets：接入 1Password（桌面审批、Service Account、Connect）；agent 通过私密卡片请求一次性密钥，不写进聊天记录。
- Managed policy：管理员可以锁定设置、限制最高权限模式、可用 Provider、远程访问。
- 后台服务：systemd、launchd、Task Scheduler；Launcher 负责平滑升级，失败时回滚数据库。
- 诊断：Diagnostics 页面、`t3 trace` 分析本地 trace、资源监控（Rust 原生）、防休眠。
- 遥测：服务端统一上报，只发产品元数据，可以关闭；可导出到自己的 OTel 接收端。
- 外观：主题、自定义 CSS、数学公式渲染、减少动效；完整的键盘焦点导航和可自定义快捷键；i18n。
- `t3` CLI：运行和管理 server、后台服务、远程访问、线程、workflow、认证、诊断。

---

## 3. 总体架构

### 3.1 拓扑

```
            ┌──────────── 客户端（只是遥控器）────────────┐
            │  Web(app.t3.codes / 本地)  Electron  iOS/Android │
            │        └─ packages/client-runtime（共享连接与状态）│
            └──────────────┬──────────────────────────────┘
                           │ HTTPS + WebSocket（Effect RPC，JSON）
                           │ 直连 / Tailscale / SSH 隧道 / T3 Connect 隧道
            ┌──────────────▼──────────────────────────────┐
            │  Environment = 一个 t3 server（apps/server）   │
            │  ├─ ws.ts / http.ts / mcp（薄传输层）            │
            │  ├─ 领域服务（project/git/vcs/terminal/preview…） │
            │  ├─ orchestration-v2（事件溯源编排核心）          │
            │  ├─ Provider 适配器（Claude/Codex/ACP/…）        │
            │  └─ SQLite（statev2.sqlite）+ 隐藏 Git ref        │
            └──────┬─────────────────────┬────────────────┘
                   │ 子进程 / SDK / JSON-RPC / ACP(stdio)
            ┌──────▼──────┐        ┌─────▼─────────────────┐
            │ claude / codex │ …    │ 用户仓库、worktree、PTY │
            └─────────────┘        └───────────────────────┘

  T3 Connect relay（infra/relay，Cloudflare Workers + Durable Objects）
  只负责：账号（Clerk）、环境链接、签发一次性 bootstrap 凭据、分配托管隧道、转发 webhook
```

**最关键的边界**：执行只发生在拥有工作区的环境里。远程客户端永远不能拿自己的文件系统、凭据或机器状态顶替环境的。桌面端虽然内置了 server，它的渲染进程也遵守同一条边界。

### 3.2 Monorepo 结构（pnpm workspace）

| 目录 | 作用 |
| --- | --- |
| `apps/server` | npm 包 `t3`：HTTP/WS 服务、编排、Provider、Git、终端、MCP、CLI |
| `apps/web` | React 19 + Vite + TanStack Router，桌面端复用 |
| `apps/desktop` | Electron 44：内置 server、预览浏览器、原生能力、自动更新 |
| `apps/mobile` | Expo 58 / RN 0.88：iOS 和 Android，含 Live Activities、小组件 |
| `apps/marketing` | Astro 官网 |
| `packages/contracts` | **全部线上协议**（Effect Schema）：命令、事件、投影、RPC 定义 |
| `packages/client-runtime` | 三端共享的连接管理、鉴权、订阅缓存、领域状态（Effect Atom） |
| `packages/shared` | 运行时工具（按子路径导出，没有 barrel） |
| `packages/provider-core` | Provider 适配器接口、driver、模型目录、ProviderHost |
| `packages/provider-*` | 各 Provider 实现（acp、acp-registry、cursor、opencode、pi、grok、kiro、muse、fx…） |
| `packages/effect-acp`、`effect-codex-app-server` | ACP 和 Codex app-server 协议的 Effect 客户端（含代码生成的 schema） |
| `packages/source-control-*` | 各代码托管平台的实现（core/definitions/github/gitlab/…） |
| `packages/secret-provider-*` | 密钥提供方（1Password） |
| `packages/ssh`、`packages/tailscale` | 远程接入 |
| `infra/relay` | T3 Connect 后端（Cloudflare，Alchemy 部署，Postgres/PlanetScale + Drizzle） |
| `infra/task-cache` | CI 任务缓存服务 |
| `native/*` | Rust/原生辅助程序：resource-monitor、libghostty-vt、apple-speech、browser-secret、KDE/Hyprland 截图 |
| `oxlint-plugin-t3code` | 约 68 条自定义 lint 规则，把架构约定写成可执行检查 |
| `evals/` | 模型行为评测（MCP 工具使用、线程标题、PR 内容、workflow 编写…） |
| `scripts/` | dev-runner、e2e 场景、性能基准、发布脚本（全部用 Effect CLI 写） |
| `.repos/` | 只读的 vendored 参考仓库（effect、alchemy-effect），给 agent 查阅用 |

### 3.3 技术栈

- **语言和运行时**：TypeScript，Node 26（Node 直接运行 `.ts`），pnpm 12。
- **核心框架**：**Effect 4**，涵盖服务、Layer、Schema、RPC、SQL、CLI、Stream、Atom。整个服务端、脚本和客户端运行时都用 Effect 写。
- **工具链**：Vite+（`vp` 统一 dev/build/test/lint/fmt），`effect-tsgo` 做类型检查（不用 tsc），oxlint、knip（禁止未使用的导出）、Vitest（Web 测试跑真实 Chromium，不用 jsdom）。
- **Web**：React 19 + React Compiler（强制，禁止手写 `useMemo`/`useCallback`）、Tailwind 4、Base UI/shadcn、Tiptap、`@pierre/diffs`（diff 渲染）、`@legendapp/list`（虚拟列表）、Shiki、KaTeX。
- **存储**：SQLite（服务端，`@t3tools/shared/nodeSqliteClient`，约 150 个迁移），Git 隐藏 ref 存 checkpoint。
- **Provider SDK**：`@anthropic-ai/claude-agent-sdk`、`@cursor/sdk`、`@muse-code/sdk`、Codex app-server（JSON-RPC）、ACP。
- **云端**：Cloudflare Workers、Durable Objects、Queues，Clerk 认证，cloudflared 隧道。

---

## 4. 核心代码方案

### 4.1 服务端：Effect 服务 + 薄传输层

所有能力都是领域服务上的方法（`project/`、`git/`、`provider/`…）。传输层（WS RPC、HTTP、MCP 工具、定时任务、CLI）只做三件事：**解码请求、调用一个服务方法、把错误映射成传输层错误**。

这样设计的原因是一个能力要同时被五种入口调用：用户点按钮、agent 调 MCP 工具、定时任务、workflow、CLI。逻辑写在某个 handler 里，其他入口就用不到。

```ts
// ws.ts：薄 handler
[WS_METHODS.projectsCreateNew]: (input) =>
  projectFolders.createNamedProject(input)
    .pipe(Effect.mapError((cause) => new ProjectCreateNewError({ cause }))),
```

约定（由 lint 和 code review 强制）：

- 一个模块一个服务：`Context.Service` tag → `make` → `layer`；依赖从 Effect 环境里 `yield*` 取，不作为参数传入。
- 可复用的函数用 `Effect.fn("Service.op")`，自动产生 tracing span。
- 错误一律是 `Schema.TaggedError`，带结构化属性；错误消息不能拼接 `cause` 的内容，也不能带原始 payload 或凭据。
- `runPromise` 只出现在应用边界（React、CLI、原生回调）。
- 鉴权和埋点在 RPC 组中间件统一做（`RpcAuthorization.ts`、`RpcInstrumentation.ts`），handler 里不重复写。

### 4.2 编排核心：事件溯源 + Outbox（`apps/server/src/orchestration-v2/`）

这是整个系统最核心的部分（约 12 万行，`Orchestrator.ts` 单文件 1.7 万行）。

```
 client/MCP/定时任务
        │ dispatch(Command)        ← 带 commandId，可幂等重试
        ▼
 ┌──────────────┐  纯决策，不做 I/O，按线程串行化
 │ Orchestrator │  读当前投影 → 产出 Events (+ Outbox effects)
 └──────┬───────┘
        ▼
 ┌──────────────┐  同一个 SQLite 事务里写入：
 │  EventSink   │  events + 投影(read model) + 命令回执 + outbox
 └──────┬───────┘  提交后 PubSub 通知订阅者（shell / thread 流）
        ▼
 ┌──────────────┐  事务提交后执行副作用：
 │ EffectWorker │  启动 provider turn、捕获 checkpoint、同步 PR…
 └──────┬───────┘  结果再以 Command 的形式回灌给 Orchestrator
        ▼
 Provider 事件 → ProviderEventIngestor → ProviderCommitBatch → EventSink
```

几条关键设计：

- **命令确认 ≠ 副作用完成**。ack 只表示意图已持久化。
- 决策函数和数据库事务里**绝不做外部 I/O**。
- **投影才是权威数据**。事件日志只保留有限的回放窗口，所以没法从头重建投影；但保留下来的事件必须跨版本可解码，schema 变更会影响启动时已存储的历史。
- **命令回执（Command receipt）**保证重试幂等：重复的 `commandId` 返回 `replayed`，ID 冲突时报错。
- 恢复：启动时先把绑定在已丢失 provider 进程上的 effect 标记为退役，不重放；重启续跑的意图也放进 outbox，等激活后再执行；每个 turn 的崩溃恢复次数有上限。
- **turn 结束和收尾是两个里程碑**：provider turn 一结束，run 就记为 `completed`；turn-end checkpoint 作为 outbox effect 稍后捕获。捕获提交前，命令决策仍把 run 视为 `waiting`，所以 steer、排队、回滚都排在捕获之后。
- 线程的 settle 状态由服务端决定，客户端只渲染持久化的结果，不根据本地时钟推导。

**命令与事件示例**（`packages/contracts/src/orchestrationV2.ts`）：

- 线程：`thread.create / fork / archive / unarchive / delete / pin / snooze / settle / stop / tag.set / metadata.update / merge_back / issue.link …`
- 运行：`message.dispatch`、`run.created / updated / interrupt`、`queue.resume`、`provider.switch`、`subagent.stop`
- Checkpoint：`checkpoint.captured`、`checkpoint.rollback`
- 其他：`project.create / update / delete`、`delegated_task.*`、`workflow.run_*`、`secret_request.*`、`notification.*`

**线程投影**（`OrchestrationV2ThreadProjection`）是一个规范化的结构：

```
thread, runs, attempts, nodes(执行树), subagents,
providerSessions, providerThreads, providerTurns,
runtimeRequests(审批/提问/密钥请求), messages, plans,
turnItems(命令/文件改动/搜索/推理/工具调用…), checkpointScopes, checkpoints,
contextHandoffs, contextTransfers, visibleTurnItems
```

App 侧的 ID（ThreadId、RunId…）是主键，Provider 侧的原生 ID 只是引用。匹配原生 ID 时必须带上 provider、session、thread 作用域。子 agent 的 turn 完成不能关闭父 run。

### 4.3 Provider 适配器（`packages/provider-core/src/server/ProviderAdapter.ts`）

每个会话运行时（`ProviderAdapterV2SessionRuntime`）实现一组统一操作：

```
ensureThread / resumeThread / injectHistory
startTurn / resumeTurn / steerTurn / interruptTurn / compactThread
respondToRuntimeRequest          ← 审批、提问的回答
rollbackThread / forkThread / readThreadSnapshot
applyModelSelection / applyThreadTitle
stopTask / stopSubagent / awaitBackgroundTasks / unloadThread
mcpApps(listTools/callTool/readResource) / mcpSignIn(start/complete)
events: Stream<ProviderAdapterV2Event>
```

适配器统一发出这些事件：`provider_session.updated`、`provider_thread.updated`、`provider_turn.updated`、`message.updated`、`turn_item.updated`、`node.updated`、`subagent.updated`、`steer.updated`、`runtime_request.updated`、`plan.updated`、`background_work.*`、`command_output.delta`、`prompt_suggestion.updated`、`turn.terminal`。

三种接入形态：

| 形态 | 适用 | 例子 |
| --- | --- | --- |
| 原生适配器（非 ACP 协议） | 一方 Provider，需要专门的 driver | Claude（Claude Agent SDK `query()`，约 1.6 万行）、Codex（`codex app-server` JSON-RPC，约 1 万行）、Cursor SDK、Muse SDK |
| 专用 ACP flavor | 一方 driver，需要 ACP 规范以外的行为 | Grok、Kiro、fx、Antigravity |
| 通用 ACP | ACP Registry 或本地 ACP 命令，**严格遵守规范，不针对任何 agent 写特例** | 任意第三方 agent |

原则：

- **编排层和客户端只读声明的能力（capabilities），从不判断 Provider 的名字**。
- 能力要如实声明。fork、回滚、steer、子 agent 不支持就关掉，让编排层降级。开着能力却在运行时失败，算 bug。
- 路由按 Provider **实例**，不按 driver 类型。实例没有配置的环境变量凭据要剥离。
- 测试用**真实 Provider 录制的回放 fixture**，走真实的编排器、适配器和投影（`record:claude-replay` 等脚本）。另有一个免费的 `Replay (dev)` ACP agent 供开发调试。
- 文档列出了多个适配器踩过的坑：配置项要等会话打开后才通告；`"Default"` 是哨兵值不是模型 ID；Stop 必须等 turn-started 信号再发；turn 结束后还会有后台任务、子 agent 回报；所有终止路径都要收尾打开的工具调用；macOS `/tmp` 这类符号链接路径。

### 4.4 传输与协议（`packages/contracts` + `apps/server/src/ws.ts`）

- **Effect RPC over WebSocket**（`RpcServer.makeProtocolWithHttpEffectWebsocket` + JSON 序列化）。`rpc.ts` 定义了约 260 个 RPC，按命名空间分组：server、pullRequests、provider、issues、workflows、projects、peerLinks、device、vcs、sourceControl、preview、scheduledTasks、terminal 等。
- 编排相关的 RPC：`orchestration.dispatchCommand`、`subscribeShell`（侧边栏）、`subscribeThread`（线程详情）、`subscribeCommandOutput`、`getThreadHistoryPage`、`getTurnDiff`、`searchThreads`…
- **线上数据预算**（CI 把关，`transferBudgetV2.integration.test.ts`）：
  - 冷启动、翻页、断线续传都有字节和行数上限，先截断再解码。
  - 线程快照**不带原始工具输出**（命令输出、文件改动正文按需拉取）。
  - **实时命令输出绕开事件系统**：适配器把输出写进 `CommandOutputHub`，客户端只在展开那一行时才订阅，否则一个繁忙的命令会淹没事件库。
  - Shell 增量同步：首屏只给活跃行（不含归档、空闲子 agent、较早的已 settle 线程），续传时发 delta。
- 前向兼容：联合类型用 `ForwardCompatibleUnion`，新字段一律 optional，保证旧客户端能连新服务端，反过来也一样。客户端和服务端版本独立，靠通告的能力协商功能。

### 4.5 认证与授权（`apps/server/src/auth/`）

- 环境**自己签发会话**。配对链接委派一组 scope，交换时只能收窄，不能扩大。
- Scope 示例：`orchestration:operate`、`terminal:operate`、`filesystem:read`、`settings:write`、`providers:manage`、`access:write`。**每个 RPC 都声明并检查自己需要的 scope**，WebSocket 握手成功不代表拥有任何额外权限。
- 支持 Cookie、Bearer、**DPoP**（绑定客户端证明密钥）。长期 token 不出现在 socket URL 里，改为先用 HTTP 换一个短期 ticket。
- 特殊主体：
  - Guest link：HMAC token 只绑定一个分享，不是会话，任何 RPC 都不接受它。
  - MCP 客户端：PKCE OAuth，无状态的客户端注册，只能访问 `/mcp`。每个 MCP 工具在 `McpToolAccess.ts` 里静态声明访问级别。
  - Peer link：通过 `T3-Mode-Limit` 头只能把权限往下收；非 Full access 的链接用 `linkOrigin` 隔离。
- Signed asset URL：只授权一个规范化后的文件，服务时按 device/inode 复核身份。
- 「项目不是文件系统沙箱」：`filesystem:read` 能读服务端 OS 用户可读的任何文件，写操作才受工作区约束。

### 4.6 客户端运行时（`packages/client-runtime`）

三端共享**每个环境一个连接 owner**：

- `connection/supervisor.ts`：唯一负责传输层重试的地方。抖动的指数退避；离线或鉴权失败时等待显式唤醒；切到前台或网络变化时先探测现有连接，探测失败才重建 socket。
- `connection/registry.ts`：按环境隔离连接；意外断开时保留注册和缓存的投影；显式移除时清空凭据、缓存和草稿。
- `authorization/service.ts`：HTTP 请求按需取最新凭据；HTTP 刷新失败不拆掉健康的 socket；临近过期的 socket 原地续期。
- `state/threads.ts`（Effect Atom）：**订阅生命周期和缓存生命周期分开**。多个挂载点共享一条实时流，最后一个卸载时停止；短期缓存保留状态和回放游标，方便快速后退。游标和状态只在更新完成后一起提交。
- 「传输健康」和「数据新鲜」是两件事：socket 打开不等于订阅已同步；离线缓存可读，但不能显示成在线。
- 断线重连**不会自动重放 mutation**，重试和幂等由每个操作自己负责。
- 客户端 mutation 统一走 `createEnvironmentRpcCommand`；受保护的方法登记在 `CLIENT_GUARDED_RPC_SCOPES`，UI 用 `permissionAtom` 控制可见性，最终仍以服务端判定为准。

### 4.7 Git、Worktree 与 Checkpoint

- `vcs/GitVcsDriver*`：封装 Git 操作；`VcsStatusBroadcaster` 推送分支和状态；定期自动 fetch。
- Worktree：`workspace/TaskFolders.ts` 是唯一执行 `t3.json` 布局命令的地方，每次执行前都检查「人批准了这段原文」、managed policy 和调用者的权限模式。
- Checkpoint：`checkpointing/CheckpointStore.ts` 把快照写成 `refs/t3/...` 隐藏 ref；`CheckpointCaptureService`、`CheckpointRollbackService` 在编排层作为 outbox effect 运行；回滚前先确认 Provider 能回滚对话。
- PR：`pullRequest/` 加 `PullRequestSyncReactor`、`PullRequestWatchReactor`，CI 变化时唤醒线程。

### 4.8 MCP：让 agent 反过来控制 T3

服务端内置一个 MCP server（`apps/server/src/mcp/`），每个线程注入一个**带认证的 MCP 会话**，让运行在里面的 agent 也能调用 T3 的能力。工具示例：

- 编排：`delegate_task`、`task_status`、`task_cancel`、`create_threads`、`ask`、`rename`、`request_secret`
- 定时任务：`schedule_task`、`list_scheduled_tasks`、`run_scheduled_task_now`
- PR 和 Issue：`pull_request_create / read / review / merge / respond`、`watch_pull_request`、`ci_logs`、`ci_rerun`、`create_issue`、`link_issue`…
- 预览浏览器：`preview_open / navigate / act / snapshot / evaluate / recording_*`
- 设备：`device_list / open / screenshot / close`
- 其他：`html_render`、`tool_search`、worktree 和 workflow 相关工具

MCP server 不可达时 turn 仍要能跑。外部 agent 也通过 OAuth 连同一个 `/mcp`。MCP 工具描述属于「面向模型的文本」，修改前要先跑 `evals/`。

### 4.9 T3 Connect（`infra/relay`）

- Cloudflare Worker 加 Durable Object，Clerk 负责身份，托管 cloudflared 隧道。
- **relay 是可信中介，但不在数据路径上**。它请环境签发一个绑定客户端 DPoP 公钥的一次性 bootstrap 凭据，客户端拿去直接找环境兑换会话。relay 看不到会话 token。
- 双向认证：环境只接受有时效、防重放的 relay 证明；relay 校验环境的签名响应。可选开启「设备审批」，把信任从 relay 转移到已批准的公钥指纹上。
- 隧道分配带 `generation` 版本号，防止延迟的清理误删一个刚被重新使用的隧道。
- webhook 转发是唯一的例外：可选离线暂存，按链接存在 Durable Object 里。

### 4.10 桌面端（`apps/desktop`）

- Electron 主进程管理内置 server（`backend/DesktopBackendManager`、`DesktopBackendPool`、`DesktopBackendRecovery`），也能把本机暴露给远程（`DesktopServerExposure`、Tailscale）。
- **原生模块不能出现在主进程的启动路径上**。可能崩溃或卡死的能力（无障碍、截窗）放进带超时的子进程或 worker。
- 预览浏览器访问远程环境的 localhost 时，用**固定的 SOCKS5 代理**经 `/api/preview/tunnel` 转发（Chromium 对 loopback 会忽略 PAC），并校验连接属于当前 OS 用户。
- 其他：自动更新（electron-updater，两阶段交接）、WSL 支持、Linux libsecret、macOS passkey、GNOME 扩展。

### 4.11 移动端（`apps/mobile`）

- Expo + RN，uniwind（Tailwind 风格）、Reanimated，Clerk Expo 登录。
- 按功能分目录：home、threads、diffs、files、issues、browser、devices、connection、cloud 等；还有 Live Activities 和小组件（`widgets/`）。
- 复用 `client-runtime`。iOS 上循环动画必须用 RN `Animated` 的原生驱动，避免 Reanimated 每帧提交把 JS 线程饿死。

### 4.12 服务端升级与崩溃恢复

- 一个稳定的 **launcher** 进程负责服务定义和持久化状态；server 子进程通过 IPC 请求升级。
- 升级流程：先持久化记录待升级状态 → 停掉旧进程 → 给 SQLite（含 WAL、SHM）拍快照 → 新版本试运行（迁移、绑定端口，卡在激活门前）→ launcher 提交 → 放开激活门。试运行失败就恢复快照，用旧版本启动。不写 down migration。

### 4.13 工程化与质量保障

- `vp run check:changed`：只跑改动相关的格式、lint、knip、类型检查、邻近测试、React Compiler 覆盖检查。
- 测试规则：事件溯源的测试要 drain `EffectWorker`，或等待具体的持久化事件或 `Deferred`；**禁止 sleep、轮询、超时、retry**，都由 lint 规则强制。
- 真实应用 e2e 场景（`scripts/scenarios/*.e2e.ts`），用 `scenarios:prove` 证明测试在 base 上失败、在 head 上通过。
- 性能基准：`report:server`、`report:client`、`mobile:metrics`、`profile:startup`，都用 A/B 交替运行并做噪声底线校准；可以统计 React 重渲染次数。
- 自定义 oxlint 规则把架构约定变成可执行检查（例如 `no-manual-memo`、`no-unreasoned-state-sync`、`no-low-value-comments`、`no-wall-clock-in-tests`、`shadcn/no-restyle`）。
- `evals/`：评测 MCP 工具描述、线程标题、PR 内容、workflow 编写等面向模型的文本。
- 面向 agent 的开发体验：`AGENTS.md`、`.agents/skills/`（`test-t3-app`、`test-t3-mobile`）、`.repos/` 参考源码、worktree 自动初始化（`t3.json` 的 `runOnWorktreeCreate`）。

---

## 5. 对 C3Code 的参考建议

### 5.1 值得直接借鉴的设计

1. **「环境（server）拥有一切，客户端只是遥控器」**。这条边界让桌面、Web、手机和远程访问共用一套执行模型，后续加远程功能不用重写。
2. **事件溯源 + outbox + 命令回执**。它解决了 agent 场景最难的几个问题：进程崩溃、重连、重试幂等、副作用和状态一致。即使简化，也建议保留「决策纯函数 + 单事务提交 + 提交后执行副作用」这个骨架。
3. **能力声明驱动的 Provider 抽象**。编排层不按 Provider 名字分支；优先接 ACP，覆盖面最广，代价最低。
4. **协议契约单独成包**（Schema 优先），从第一天起考虑前向兼容。
5. **线上数据预算**：快照不带原始工具输出；命令输出走单独的通道，按需订阅。
6. **Checkpoint 用隐藏 Git ref**，不污染用户分支。
7. **把能力做成服务方法，同时暴露给 UI 和 MCP**，agent 才能互相委派和自动化。

### 5.2 建议裁剪或推迟的部分

T3 Code 已经是 127 万行的成熟产品，C3Code 起步时不需要这些：T3 Connect 云隧道和 relay、移动端、Workflows 引擎、Devices/SnapShots/内置浏览器、8 种代码托管平台、managed policy、guest link、peer link、自研 launcher 升级回滚。

### 5.3 一个可行的 MVP 切片（供讨论）

| 层 | MVP 范围 |
| --- | --- |
| Server | Node + SQLite；最简事件存储和投影；WebSocket RPC；项目、线程、run 三个概念 |
| Provider | 先接 1–2 个：Claude（Agent SDK）和 Codex（app-server），或者先只做通用 ACP |
| 交互 | 流式消息、工具调用展示、审批请求、Stop、排队、steer |
| Git | worktree 线程、turn diff、checkpoint 回滚、一键 commit/PR（只支持 GitHub） |
| 客户端 | Web 单端（Electron 外壳可以后加）；局域网配对 + token 认证 |

开工前需要拍板的决定：

1. ~~是否也采用 Effect 作为全栈基础~~（**已定，2026-11-30：采用**，见 [c3code-approach.md](c3code-approach.md) 第 3.2 节）。它带来强类型错误、依赖注入和 tracing，但学习曲线陡，生态也小众。
2. Provider 接入优先级：通用 ACP 优先，还是 Claude/Codex 原生优先。
3. 事件溯源做到什么程度：完整的 outbox，还是先用简化的状态机。

### 5.4 合规提醒

- T3 Code 的代码是 MIT 许可，可以参考，也可以复用，但要保留版权声明；**名称、Logo、图标不能用**，复用代码的派生项目必须明确声明自己是非官方项目（见 `TRADEMARK.md`）。
- 你给 C3Code 用的那句标语 *"The open-source control plane for coding agents."* 和 T3 Code README 的标语一字不差。再加上「C3Code」和「T3 Code」读音、拼写都接近，容易让人以为两者有关联。建议另写自己的标语，并考虑名称是否需要再拉开距离。
