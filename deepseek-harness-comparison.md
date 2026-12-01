# DeepSeek Harness 与 Orca、T3 Code 等项目的对比

> 日期：2026-11-30。
> 依据：[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 快照 `841f76d3`（2026-11-28，`0.2.3-alpha.3`），克隆在 `work/reference/deepseek-harness/`。只读了架构文档、安全说明、各包 README 和默认配置，没有通读源码，也没有运行。
> 参考：Viden 的三份研究（`viden/proposals/deepseek-harness-*.md`），它们基于 8 月 13 日的 `0.1.0-rc.5`，**部分结论已过期**（见第 4 节）。
> 其他项目的资料见 [competitor-architecture.md](competitor-architecture.md) 和 [mechanisms-orca-vs-t3.md](mechanisms-orca-vs-t3.md)。
> 标注：**[事实]** 来自仓库或 API；**[判断]** 是我的分析。

---

## 1. 结论

1. **它们不在同一层** [判断]。DeepSeek Harness（`dsh`）是 **harness**：自己调用模型、执行工具、管沙箱，和 Claude Code、Codex、opencode 同类。Orca、T3 Code、Happy、Paradev、Vibe Kanban 主要是 **控制平面**：驱动别人的 agent。
2. **两层正在重叠** [判断]。dsh 已经有 Web UI、桌面端、工作区列表、定时任务、agent team、workflow，还能把任务委派给 Claude Code 和 Codex。但外部 agent 在 dsh 里只是一次性的无人值守子任务，不是用户能持续交互的会话。
3. **对 C3Code，它首先是要接入的 agent，其次是设计参考** [判断]。它提供标准 ACP 服务（`dsh --profile acp`）。T3 的文档就拿它当「本地 ACP 命令」的示例，Orca 也已经支持它。
4. **「可验证」这个位置仍然空着** [判断]。dsh 的日志和崩溃恢复做得很扎实，但在我读过的材料里，没有找到独立 verifier、合并门或 AI 行归因。它的实验性 `tool-ralph` 自己写明：完成与否由 worker 自行声明，没有独立的评估者 [事实]。

---

## 2. 基本情况 [事实]

| 项目 | DeepSeek Harness |
| --- | --- |
| 星数 | 289,263（GitHub API，2026-11-30），高于本次调研的其他所有项目 |
| 建库时间 | 2026-08-13 |
| 许可 | MIT |
| 成熟度 | 开发者预览版，官方声明会有破坏性变更；`SAFETY.md` 写明未经安全审计，不能当作安全或可用于生产的软件 |
| 规模 | `packages/` 下有 428 个 `package.json`；`packages` 和 `apps` 约 68 万行 TS/TSX（粗略统计，已尽量排除测试） |
| 技术 | Node.js + TypeScript，基于 Cordis 插件框架（「一切皆插件」） |
| 形态 | Web、Electron 桌面端、headless、SDK（TypeScript / Python）、ACP 服务 |

---

## 3. 对比

### 3.1 架构与产品

| 维度 | DeepSeek Harness | Orca | T3 Code |
| --- | --- | --- | --- |
| 层次 | Harness，正在向控制平面扩展 | 控制平面，终端优先 | 控制平面，结构化优先 |
| 谁跑 agent 循环 | 自己跑，循环本身也是可替换的插件 | 各家 CLI / SDK | 各家 CLI / SDK |
| 扩展方式 | 模型、工具、会话日志、沙箱、UI 都是插件，用 YAML patch 按行替换 | hook、skills、插件 | Provider 适配器加能力声明 |
| 权威状态 | 只追加的会话事件日志；默认 JSONL，SQLite 可选，出厂配置不启用 | 快照、缓存和各 CLI 的 transcript | SQLite 事件、投影和 outbox，单事务提交 |
| 崩溃恢复 | 模型请求前、顶层工具执行前、下一步开始前各落盘一次；落盘失败就不执行。中断的工具调用标为「结果未知」，不自动重试 | PTY daemon 让 agent 在 App 退出后继续运行 | 丢失进程的副作用退役；续跑次数有上限 |
| 格式演进 | 会话格式逐级迁移（v0 → v4） | 未专门核对 | 保留的历史事件必须能跨版本解码 |

### 3.2 安全与审批

| 维度 | DeepSeek Harness | Orca | T3 Code |
| --- | --- | --- | --- |
| 日常防线 | 操作系统级沙箱：`read-only`、`workspace-write`、`danger-full-access`。无法执行时报 `SANDBOX_UNAVAILABLE`，不会退化成无沙箱运行 | 各 agent 自己的权限机制 | 只开放 Provider 原生支持的权限模式 |
| 沙箱范围 | **只管文件**，不限制网络、进程、系统调用、设备和凭据；每次执行报告 `full` 或 `partial` | 取决于 agent | 取决于 Provider |
| 何时问人 | 主要在命令被沙箱拒绝、需要放宽一档时；审批只对当次请求有效，没人应答就拒绝 | agent 自己弹出；Claude 可通过 PermissionRequest hook 远程应答 | 运行时请求卡片 |
| 审计 | 每次审批请求和结果都记入会话日志 | 未专门核对 | 请求和状态会持久化 |
| Plan mode | 软约束：所有工具仍可用，要强制限制得靠沙箱和审批 | 取决于 agent | 交互模式，和权限模式分开 |
| 自动审查 | 实验功能，默认关闭；官方说明它可能放行不安全的操作 | 未专门核对 | 使用 Provider 自带的 Auto 模式 |

### 3.3 多 agent 协作

| 维度 | DeepSeek Harness | Orca | T3 Code |
| --- | --- | --- | --- |
| 自家子 agent | 在同一进程内，spawn 或 fork；会话持久化，可以继续发消息 | 用各 agent 自带的，或启动 Orca worker | 用 Provider 自带的，或 `delegate_task` |
| 委派给 Claude Code / Codex | 可选安装。每次都是**一次性、无人值守**的新会话，只返回最终答案；工具过程、用量和 diff 不进父会话 | worker 是完整会话，可以查看、引导和提问 | 子线程是完整线程，有自己的输入框 |
| 外部 agent 的审批 | 不经过人：Claude Code 默认 `dontAsk`，Codex 默认 `never`，由预设模式决定放行或拒绝 | 升级通知给 coordinator，默认只有人能批准 | 冒泡到父线程，由人处理 |
| 上下文传递 | 外部 agent 只拿一份自包含任务；自家 fork 子 agent 继承历史 | 自包含的 spec，需要时再读取输出 | 只给 `task`，按需读取线程 |
| 协调方式 | 按名字发消息、中断、等待收件箱；agent team 提供持久化任务板，用比较并交换（CAS）领取任务，**默认关闭** | Run、Task、Dispatch、信箱、决策门 | MCP 工具，完成后唤醒父线程 |
| 文件隔离 | **Team 成员共用一个 checkout**；worktree 还是实验功能 | 可选当前或新建 worktree | 可选独立 worktree |
| 编排脚本 | `workflow` 工具：JS 脚本，提供 `agent()`、`parallel()`、`pipeline()` | CLI 任务依赖 | Workflows（Labs，持久化 TS 脚本） |

### 3.4 远程

| 维度 | DeepSeek Harness | Orca | T3 Code |
| --- | --- | --- | --- |
| 远程访问 UI | 默认只监听本机；远程访问需要自己配反向代理。已有启动令牌换 Cookie、来源校验和可选 TLS | relay、Tailscale、远程 server | 直连、Tailscale、SSH、T3 Connect |
| 远程执行 | 有 SSH 文件系统、子进程和沙箱插件，可以在远程 POSIX 主机上执行 | SSH、远程 server、云 VM | 在远程机器上运行 server |
| 细粒度权限 | 有面向非所有者连接的角色和资源策略 | 配对后基本是完整控制 | 每个 RPC 检查 scope |
| 官方手机 App | 仓库 `apps/` 里没有 | 有 | 有 |

### 3.5 和 Happy、Paradev、Vibe Kanban 比 [判断]

- **Happy** 的长处是手机接管和端到端加密；dsh 没有对应的官方产品。
- **Paradev** 的长处是并行 workspace 和云端执行；dsh 的 worktree 还在实验阶段。
- **Vibe Kanban** 的核心是「任务 → 执行 → 审阅」；dsh 的核心是 agent 运行时，交付审阅不是它的主线。
- 反过来，这三家都没有 dsh 这样可整体替换的 agent 循环。

---

## 4. Viden 8 月研究中已过期的结论 [事实]

| 8 月（`0.1.0-rc.5`） | 现在（`0.2.3-alpha.3`） |
| --- | --- |
| 约 219 个包 | 428 个 |
| Web 没有认证，只有信任栅栏 | 有令牌和 Cookie 认证、可选 TLS，以及非所有者访问策略；来源校验仍保留 |
| 会话格式版本固定为 0，拒绝迁移 | 有 v0 → v4 的逐级迁移 |
| 流式输出的每个 chunk 都落盘 | 未完成的 assistant 流只是临时状态，完成后才作为消息落盘 |

以下结论仍然成立：

- 一切皆插件。
- 默认以 JSONL 为准，SQLite 可选但出厂不启用。
- 沙箱不管网络。
- Plan mode 是软约束。
- 外部 Claude Code 和 Codex 子 agent 都是无人值守的一次性任务。

Viden 的 `docs/harness-direction` 如果还要引用这份研究，建议先更新（这次没有改动 Viden 仓库）。

---

## 5. 优点和缺点 [判断]

**优点**

- 自己掌控 agent 循环，所以能拦截每次工具调用，日志也比从外部观察到的更完整。
- 落盘和沙箱失败时都拒绝执行，沙箱还会如实报告限制是否完整。
- 可替换性最强，适合研究和定制 agent。

**缺点**

- 还在预览阶段，接口不稳定，也没有经过安全审计。
- 插件数量多、组合复杂。按 Viden 8 月的研究，第三方插件和主进程权限相同，没有隔离（这次没有重新核对源码）；现在的 `SAFETY.md` 仍提醒恶意插件可能损坏主机或泄露凭据。
- 沙箱不管网络，所以不能防止数据外传。
- 外部 agent 的执行过程不进父会话，**父会话无法据此复核它们的工作**。
- Team 成员共用 checkout，并行改代码时容易冲突。

---

## 6. 对 C3Code 的影响 [判断]

### 6.1 接入方式

1. **走通用 ACP 适配器**（`dsh --profile acp`），不写专用驱动。这和方案 3.3 的接入顺序一致。
2. 它的 ACP 服务支持：创建、恢复和关闭会话，选择模型，挂载 MCP server，取消任务，以及标准的 `session/request_permission`（一次性允许或拒绝）[事实]。
3. 它不支持 fork、transcript 回放、删除会话，也不提供 dsh 专有的计划和待办卡片 [事实]。所以 C3Code 必须**自己保存完整的事件记录**，不能指望以后从 dsh 补取。
4. 门控强度标为 `cooperative`。dsh 自带的沙箱记为一条附加证据，不能据此升为 `full`，因为限制由 dsh 自己执行，而且不管网络。另外，它的审批主要在需要放宽沙箱时才触发，**没有收到审批请求不等于没有改动文件**，仍然需要 worktree 和退出时的 diff 门。
5. dsh 还在快速变化，要固定并记录测试过的版本，用录制的回放 fixture 做兼容测试。

### 6.2 值得借鉴

| 设计 | 用在 C3Code 哪里 |
| --- | --- |
| 有副作用的操作执行前先落盘，失败就不执行 | 派发任务、合并、push 等 C3Code 自己执行的操作；agent 内部的工具调用只有在能拦截时才适用 |
| 中断的工具调用标为「结果未知」，不自动重试 | 崩溃恢复；这种结果不能算作通过的证据 |
| 如实报告限制是 `full` 还是 `partial` | 和 `gate_strength` 一起展示，但分成两个字段：一个说明 C3Code 能拦住多少，一个说明沙箱限制是否完整 |
| 审批只对当次有效，没人应答就拒绝，请求和结果都入日志 | 审批证据 |
| 用比较并交换（CAS）领取任务 | 防止两个 worker 领到同一个任务 |
| 会话格式逐级迁移 | 事件表的版本升级 |

### 6.3 不建议照搬

- **一切皆插件**：C3Code 早期只需要少量类型明确的接口，重点是 lane 适配器和 verifier。
- **自己写 agent 循环**：这会重复 Viden 范围翻倍的问题。
- **共用 checkout 的团队模式**：并行写代码时，每个任务用独立的 worktree。
- **只拿外部 agent 的最终答案**：C3Code 需要保留过程、用量和 diff 作为证据。
- **把 plan mode 当安全边界**：它只是提示词约束。

### 6.4 竞争风险

dsh 星数增长很快，又在往控制平面扩展，以后可能补上 worktree、PR 审阅和远程访问。C3Code 不应该和它比谁的 agent 更强，而要坚持两点：**跨厂商**（同一套标准检查 Claude、Codex、dsh 等 agent 的产出）和**独立验证**（检查者不是干活的 agent 或它的 harness）。

---

## 资料来源

- [DeepSeek Harness 仓库](https://github.com/deepseek-ai/deepseek-harness)：`README.md`、`SAFETY.md`、`docs/architecture.md`、`docs/user/guide/public-deployments.md`、`packages/bundle/base/cordis.patch.yml`，以及 `packages/` 下的 `acp`、`subagent`、`team`、`workflow`、`sandbox`、`session`、`interaction`、`plan`、`ssh`、`host`、`api`、`experimental` 等包的 README
- T3 Code：`docs/user/providers-acp.md`；Orca：`docs/site/content/docs/agents/supported.mdx`、`src/main/dsh/`
- Viden：`proposals/deepseek-harness-summary.md`、`deepseek-harness-deep-read.md`、`deepseek-harness-directions.md`
- 媒体报道（仅作背景，星数以 GitHub API 为准）：[The New Stack](https://thenewstack.io/deepseek-harness-open-source-plugins/)
