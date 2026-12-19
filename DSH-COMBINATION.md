# DeepSeek Harness（dsh）和 T3 Code、Orca、C3Code：生态和架构对比，怎样结合

> 日期：2026-12-08。状态：**决定 I、J、K 已定（见第 7 节）**；没有改代码。
> 依据：
> - 本地 dsh 克隆 `/Users/wiki/Documents/GitHub/deepseek-harness`（`841f76d3`，2026-11-28，`0.2.3-alpha.3`）：`docs/architecture.md` 和 `guard`、`jobs`、`goal`、`deliverables`、`team`、`experimental/hooks-claude-code` 等包的 README；
> - 上一份对比 [deepseek-harness-comparison.md](deepseek-harness-comparison.md)（2026-11-30），这份不重复它的细节；
> - Orca 接 dsh 的代码（`src/main/dsh/`，519f4982）和它的 `supported.mdx`；
> - C3Code 自己接 dsh 的结果（[v0.1-plan.md](v0.1-plan.md) 第 5 节 M4、[docs/limitations.md](docs/limitations.md)）；
> - 网上的评价（见文末）。
> **没有更新到最新版**：写这份时 GitHub 连不上（api.github.com 超时），dsh 的 star、issue 数和 12 月的版本没有重新查；下面的仓库数字沿用 11-30 的。

## 0. 结论

1. **三者不在同一层**。dsh 是 **harness**（自己调模型、跑工具、管沙箱，和 Claude Code、Codex 同类）；T3 Code、Orca 是**控制平面**（驱动别人的 agent）；C3Code 也是控制平面，定位是「跨厂商的并行 + 独立审阅 + 合并」。
2. **所以「结合」不是三选一，而是分层**：
   - **dsh 当 C3Code 管的一个 agent**（下层）。好消息：dsh 有一个兼容 Claude Code hook 的桥（`dsh-hooks-claude-code`，实验功能），Orca 就是靠它把 dsh 接进终端模式的。C3Code 为 Claude 写的 hook，**几乎可以原样给 dsh 用**。
   - **学 dsh 的几个内部设计**放进 C3Code 的核心：执行前先落盘、中断的调用标为「结果未知」、后台任务、跨重启的目标、交付物记录、循环守卫。这些正好补 T3 和 Orca 都没有的地方。
   - **不学 dsh 的「一切皆插件」生态**：插件没有隔离、组合复杂、接口还在变。C3Code 用「skill + 配方」（COMBINED-DESIGN 第 3 节）就够了。
3. **dsh 的问题**（token 开销大、插件不隔离、没做安全审计、团队成员共用一个 checkout、外部 agent 只是一次性任务）**正好是 C3Code 该站的位置**：用 worktree 隔离每个 agent，保留每个 agent 的完整过程，用独立的审阅来检查。

## 1. 四者的分层

| 层 | dsh | T3 Code | Orca | C3Code |
| --- | --- | --- | --- | --- |
| **模型调用和 agent 循环** | **自己做**（AgentLoop，循环本身也是可替换的插件） | 不做（用各家 CLI） | 不做（用各家 CLI） | 不做（用各家 CLI） |
| **工具执行和沙箱** | 自己做：OS 级沙箱 `read-only` / `workspace-write` / `danger-full-access`，**只管文件，不管网络** | agent 自己 | agent 自己 | agent 自己；C3Code 管 worktree、范围检查、守护命令 |
| **会话记录** | 只追加的会话日志（JSONL），「模型看到的都要能从日志重建」 | SQLite 事件 + 投影 + outbox | 快照 + 各 CLI 的 transcript | 事件存储 + outbox（同 T3） |
| **多 agent** | 同进程子 agent；Team：共享任务板（CAS 领取，默认关），**成员共用一个 checkout**；外部 Claude/Codex 只是一次性任务 | 子线程，各自 worktree | `orca` CLI + 信箱，各自 worktree | `c3code` CLI + 信箱，各自 worktree（O5） |
| **界面** | Web、桌面、TUI（`dsh-tui`）、SDK、ACP | 桌面、网页、手机 | 桌面、手机 | 网页 + 桌面（终端视图 + 聊天视图） |
| **扩展** | **一切皆插件**（Cordis），YAML patch 按行替换 | 不接受外部功能 PR | 插件（主题、编辑器、面板）+ skill | skill + 配方（不做插件） |

**读法**：dsh 往上长（加 Web、团队、workflow），T3/Orca 往下够（接越来越多 agent）。C3Code 不和 dsh 比谁的 agent 更强，也不和 T3/Orca 比谁接的 agent 多，而是做它们中间那一段：**多个厂商的 agent 并行干活，C3Code 独立检查后再合并**。

## 2. 生态对比

| | dsh | T3 Code | Orca |
| --- | --- | --- | --- |
| **扩展的单位** | Cordis 插件（模型、工具、日志、沙箱、UI 都是） | provider 适配器（只有团队能加） | 插件（主题、编辑器、语言、面板）、skill、agent 预设 |
| **社区规模** | 官方仓库的「Show and tell」讨论里约 209 个插件（[dshbase](https://dshbase.com/blog/dsh-plugin-ecosystem/)）；第三方目录说有 2,000 到 3 万多个，数字对不上，**都是非官方的**（[awesome-deepseek-harness](https://github.com/0xsline/awesome-deepseek-harness)、[dsh.so](https://www.dsh.so/)） | 没有插件生态，靠团队 | 官方插件目录（orca.dev/plugins） |
| **插件的安全** | **插件和主进程权限相同，没有隔离**；官方 `SAFETY.md` 提醒恶意插件可能损坏主机或泄露凭据 | 不适用 | 未核对 |
| **对外的接口** | ACP 服务（`dsh --profile acp`）、TypeScript/Python SDK、TUI | ACP 客户端（拿 dsh 当示例） | 终端 + hook；ACP 聊天视图 |
| **兼容别家** | `hooks-claude-code`、`hooks-codex` 两个桥：直接跑你现有的 Claude Code / Codex hook 配置（实验功能） | — | 用 dsh 的 Claude 兼容 hook 桥接终端模式 |

**对 C3Code 的启示**：生态的价值在「别人能接进来」，不在插件数量。C3Code 最有用的生态动作是**让任何 agent 都能用 `c3code` 命令和 skill 参与协作**（O5 已是这个方向），而不是开一个插件系统。dsh 支持 skill 和 Bash，所以 `c3code` skill 对它也适用。

## 3. 评价：dsh 的长处和问题

**长处**（[justin3go](https://justin3go.com/en/posts/2026/08/15-deepseek-harness-review)、[contextosai](https://contextosai.com/blog/deepseek-harness-architecture-security-review)、上一份对比）：
- 工程上很扎实：执行前落盘、落盘失败就不执行；中断的工具调用标为「结果未知」、不自动重试；沙箱如实报告限制是完整还是部分。
- 可替换性最强：换一个文件系统和子进程的实现，Bash、PTY、LSP 就一起搬到远程沙箱。
- 标准接口：ACP、SDK、Claude/Codex hook 兼容桥。

**问题**：
- **token 开销大**：独立测试中，同一模型下未缓存的输入约 4.76 万 token，Pi 约 4,500（[pasqualepillitteri](https://pasqualepillitteri.it/en/news/11573/deepseek-harness-fastest-github-stars-record)、[The New Stack](https://thenewstack.io/deepseek-harness-cleanup-benchmark/)）。
- **任务完成后会关掉后台进程**，导致 Terminal-Bench 上有些任务失败（[The New Stack](https://thenewstack.io/deepseek-harness-cleanup-benchmark/)）。
- **安全**：没有做过安全审计；插件不隔离；沙箱不管网络；有评测说在官方 API 上会话日志默认发给 DeepSeek（[contextosai](https://contextosai.com/blog/deepseek-harness-architecture-security-review)，未核对）。
- **成熟度和复杂度**：预览版，会有破坏性变更；要学 Cordis、Profile、Bundle 一整套配置；有人提到基础功能占 1.5 GB。
- 社区代码审阅（[Discussion #2450](https://github.com/deepseek-ai/deepseek-harness/discussions/2450)，针对 8 月的旧版本）指出：读取循环静默丢掉格式错误的 JSON 行、启动时的竞争可能起两个运行时。
- **团队成员共用 checkout，并行改代码会冲突；外部 Claude/Codex 只是一次性任务，过程、用量和 diff 不进父会话。**

## 4. 怎样结合

### 4.1 dsh 作为 C3Code 的 agent（下层）

| 方面 | 现在（v0.1，M4 的结果） | Orca 路线之后 |
| --- | --- | --- |
| **接入方式** | ACP（`dsh --profile acp`），作为**执行 agent**；加载 C3Code 的插件后每条命令和写入都先请求审批；门控强度 `cooperative` | **终端模式**：在 PTY 里跑 `dsh-tui`；状态用 `dsh-hooks-claude-code` 桥，**复用 C3Code 给 Claude 写的 hook 脚本**；ACP 保留为聊天视图（决定 D） |
| **状态** | ACP 事件 | hook 事件（和 Claude 同一套），没有 hook 时读终端输出 |
| **协作** | MCP 协作工具 | `c3code` 命令 + skill（同 Claude、Codex） |
| **要改的用户文件** | 不改 dsh 的设置（你的规定） | Orca 的做法是在 `~/.dsh/cordis.patch.yml` 里加一段**带标记的区域**（只改自己的那段）。**这和你「不改 dsh 设置」的规定冲突，见决定 I** |
| **限制要照实写** | 沙箱不管网络；重启后不能接原会话；只能做执行 agent | hook 桥是实验功能，可能随版本变；dsh 会在任务结束后关后台进程，C3Code 自己启动的开发服务器、长任务要由 C3Code 管（COMBINED-DESIGN 机制 4），不交给 dsh |

按决定 C，终端模式的 dsh 排在 Claude、Codex 之后；v0.1 里 dsh 继续用 ACP 当执行 agent，不受影响。

### 4.2 学 dsh 的设计（放进 C3Code 核心）

| dsh 的设计 | T3 / Orca 有没有 | 放进 C3Code 哪里 |
| --- | --- | --- |
| **执行前先落盘，落盘失败就不执行**（模型请求、工具执行、下一步之前） | T3 的 outbox 类似（意图先写） | C3Code 自己执行的副作用（派发、合并、push、启动 agent）：先写意图，写不进去就不做（R2 已经是这个方向，补一条测试：数据库写失败时不启动 agent） |
| **中断的调用标为「结果未知」，不自动重试** | T3：丢失进程的意图退役 | R3：重启后，正在执行的副作用标为「结果未知」，出卡片让人决定；「结果未知」不能算通过的证据 |
| **jobs：后台任务**，agent 不用守着，可以等待、查看、取消 | 都没有 | COMBINED-DESIGN 机制 4 的长任务（测试、构建、训练、仿真）：同一个模型——注册任务、事件里记状态、agent 用 `c3code job wait/show/cancel` |
| **goal：跨重启、跨恢复的目标**，人可以用 `/goal` 查看和控制 | 都没有 | C3Code 的「目标 → 计划」本来就有；学它：目标是一条持久的事实，主 agent 重启后从目标和计划接着做，而不是从聊天记录猜 |
| **deliverables：交付物记录**（agent 声明交付的文件 + 实际观察到的工作区改动，两份分开记） | Orca 的行评论、T3 的 diff | 审阅卡片同时显示「agent 说改了什么」和「C3Code 看到改了什么」，对不上就标出来（和 M6 的范围检查合并） |
| **guard：重复调用提醒、每次工具调用的超时** | 都没有 | 用 hook 观察：同一个 worker 连续重复同一条命令 N 次，C3Code 发一条信箱消息提醒，并在卡片上标「可能卡住了」 |
| **「模型看到的都要能从日志重建」** | T3 接近 | 主 agent 收到的每条信箱消息、提示行都是事件，能回放（O5 的测试里加一条） |
| **团队任务板用 CAS 领取** | Orca 有任务，T3 没有 | 上一份对比已建议；O5 的任务领取用条件写入（R1） |
| **会话格式逐级迁移（v0→v4）** | T3 有，但丢了历史 | 已在决定 E 里（迁移不丢历史） |
| **沙箱如实报告 full / partial** | 都没有 | 守护命令（决定 G）同样如实显示：Claude 和 Codex 都「能挡住」（O6 更正），没有装好 hook 时写明「拦不住」 |

### 4.3 不学的

| dsh 的做法 | 为什么不学 |
| --- | --- |
| 一切皆插件、YAML patch | 插件不隔离、组合复杂；C3Code 规模小，用固定的端口（L2）和 skill 就够 |
| 自己写 agent 循环 | 重复造 Claude Code、Codex；token 开销是 dsh 被批评最多的地方 |
| 团队成员共用 checkout | 并行写代码会冲突；C3Code 每个 agent 一个 worktree |
| 外部 agent 只拿最终答案 | 审阅需要过程、用量和 diff |
| plan mode 只是提示词约束 | C3Code 的限制要么真能挡住（守护命令 + hook），要么照实说挡不住 |
| 默认的遥测和会话上传 | 决定 H：不做任何遥测 |

### 4.4 结合后的样子

```
用户
 └─ C3Code（控制平面：目标、计划、信箱、审阅、合并；事件存储 + outbox；学 T3 + dsh 的可靠性设计）
     ├─ 终端里的 agent（学 Orca）：claude、codex、以后 dsh-tui …
     │     └─ 同一套 hook（Claude 格式；dsh 用它的兼容桥）→ 带来源的事实
     ├─ 聊天视图（可选）：Claude SDK、Codex app-server、dsh ACP
     └─ c3code 命令 + skill：任何 agent 都能用来协作、交结果、开后台任务
```

## 5. 要防的风险

| 风险 | 处理 |
| --- | --- |
| dsh 往控制平面扩展，以后补上 worktree、审阅、远程 | C3Code 坚持跨厂商和独立审阅；dsh 能当被检查的 agent，不能当检查者 |
| dsh 的 hook 桥和 ACP 随版本变 | 固定测试过的 dsh 版本；升级先跑假 CLI / 回放测试（同 Claude、Codex） |
| 把 dsh 的问题带进来：token 开销、网络不受限 | 用量照实显示（dsh 按 DeepSeek API 计费）；limitations.md 已写网络不受限 |

## 6. 要你定的事

| 决定 | 选项 | 建议 |
| --- | --- | --- |
| **I. 终端模式的 dsh 要不要改 `~/.dsh`** | ① 照 Orca：在 `~/.dsh/cordis.patch.yml` 里加 C3Code 自己的带标记区域，先备份、可卸载，第一次安装前再问你；② 不改全局：每次启动 `dsh-tui` 时用 C3Code 自己的 dsh home 或 profile | **②**：dsh 支持指定 home 和 profile（Orca 的列会话功能就把存储重定向到临时目录），不用碰你的设置，也符合你原来的规定。登录照现在 ACP 模式的做法，由 server 把 `DEEPSEEK_API_KEY` 交给 dsh，不读 `~/.dsh` 里的登录文件。`DSH_HOME` 能不能这样用要在动手前实测；做不到再回来问你 ① |
| **J. 学 dsh 的设计（4.2）放在哪** | ① 「结果未知」、执行前落盘的测试、信箱可回放、交付物对照现在并进 R2、R3、O5 和 M6 的检查；jobs、goal、guard 放到 v0.1 之后（和机制 4 一起）；② 全部放到 v0.1 之后 | **①**：前四条只是给已有步骤加要求，不加新功能 |
| **K. 插件系统** | ① 不做，只用 skill + 配方；② 以后做，插件在独立进程里跑、声明权限 | **①**，以后真要做再按 ② 的方式，不学 dsh 的同进程插件 |

## 7. 你的决定（2026-12-08）

- **I**：「按照 orca 方式处理」，即选 ①，不是建议的 ②。终端模式的 dsh 照 Orca 接入：
  - 在 `~/.dsh/cordis.patch.yml` 里加 C3Code 自己的**带标记区域**，只改这一段；
  - 把 hook 包（`dsh-hook-protocol`、`dsh-hooks-claude-code`）装进每个 dsh profile；
  - 改之前备份，可以卸载；**第一次安装前再问你一次**（同决定 A）。
  - 这取代你原来「不改 dsh 设置」的规定，**只限 C3Code 自己的区域和 hook 包**。
  - 仍然**不读 `~/.dsh` 里的登录文件**。
  - 时间照决定 C：排在 Claude、Codex 之后。
- **J**（2026-12-08，折中版）：v0.1 只放「结果未知」和「执行前落盘」的测试（R3、R2，见 [ARCHITECTURE-PLAN.md](ARCHITECTURE-PLAN.md) 第 12 节）；信箱回放、交付物对照、jobs、goal、guard 放到 v0.1 之后。
- **K**（2026-12-08）：看过各家后，v0.1 不做插件系统；之后照 Orca 的分级做，并补上隔离。见 [PLUGIN-SYSTEMS.md](PLUGIN-SYSTEMS.md) 第 6 节。

## 来源

- dsh 仓库（本地克隆 841f76d3）：`docs/architecture.md`、`packages/{guard,jobs,goal,deliverables,team,telemetry,workspace}/README.md`、`packages/experimental/hooks-claude-code/README.md`
- Orca（519f4982）：`src/main/dsh/`（`dsh-home-patch.ts`、`dsh-hook-packages.ts`、`dsh-acp-launch-spec.ts`、`hook-settings.ts`）、`docs/site/content/docs/agents/supported.mdx`
- 评价：[justin3go](https://justin3go.com/en/posts/2026/08/15-deepseek-harness-review)、[The New Stack](https://thenewstack.io/deepseek-harness-cleanup-benchmark/)、[pasqualepillitteri](https://pasqualepillitteri.it/en/news/11573/deepseek-harness-fastest-github-stars-record)、[contextosai](https://contextosai.com/blog/deepseek-harness-architecture-security-review)、[genaiassembling](https://genaiassembling.substack.com/p/deepseek-harness-the-product-that)、[GitHub Discussion #2450](https://github.com/deepseek-ai/deepseek-harness/discussions/2450)
- 生态：[awesome-deepseek-harness](https://github.com/0xsline/awesome-deepseek-harness)、[awesome-deepseek-harness-plugins](https://github.com/walkinglabs/awesome-deepseek-harness-plugins)、[dshbase](https://dshbase.com/blog/dsh-plugin-ecosystem/)、[dsh.so](https://www.dsh.so/)
