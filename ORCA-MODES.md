# Orca 的 CLI 模式和 Chat 模式

> 日期：2026-12-08。依据：Orca 源码（519f4982，MIT）和它的文档：
> - 文档：`docs/site/content/docs/agents/{native-chat,supported,session-history,hibernation,hooks-memory}.mdx`、`model/{agents-sessions,session-restore}.mdx`；
> - 源码：`src/shared/agent-launch/catalog/`、`src/main/{acp,claude/structured,codex/structured,native-chat,agent-hooks,daemon}/`；
> - 之前的 [ARCHITECTURE-DEEPDIVE.md](ARCHITECTURE-DEEPDIVE.md) 第 3、4、5、6 节。
> 只读了文档和代码结构，没有运行 Orca 或 T3 Code。第 7 节和 T3 Code 比。

## 0. 一句话

- **CLI 模式**：agent 自己的命令行界面跑在真实终端里，Orca 在旁边**观察**：用 hook 和终端输出判断状态，往终端里**输入**任务。
- **Chat 模式**：Orca 直接**和 agent 说协议**（SDK、app-server 或 ACP），自己画聊天界面，会话状态存在 Orca 里。
- 每个 agent 可以选 Chat 或 CLI；同一段对话能在两种模式之间复制过去继续。**新用户首次引导时默认选 Chat**，老用户保持原来的选择。

## 1. 总览

| | CLI 模式（终端） | Chat 模式（结构化聊天） |
| --- | --- | --- |
| **用户看到的** | agent 自己的终端画面（xterm.js） | Orca 画的聊天界面：对话记录、输入框、agent 控件 |
| **Orca 和 agent 怎么连** | 在 PTY 里启动 CLI；Orca 只读写终端字节流 | 按 agent 用协议：Claude 用 Agent SDK，Codex 用 `codex app-server`，其他约 20 个用 ACP |
| **怎样交任务** | 第一条放在命令行参数里；之后用 bracketed paste 贴进输入框再回车 | 协议里的「发消息」请求 |
| **怎样知道状态** | hook（POST 到本机 hook server）为主，终端输出（OSC 7501、标题）补充 | 协议事件直接告诉 Orca |
| **审批** | 默认跳过权限（各 CLI 的 bypass 参数）；Manual 时只有 Claude 能通过 hook 显示成卡片，Codex 在自己终端里问 | 按聊天的权限模式，由 Orca 显示和回答 |
| **会话状态存哪** | agent 自己的 transcript 文件；Orca 记布局和终端回滚 | Orca 自己的会话日志（journal） |
| **支持哪些 agent** | 任何 CLI（目录里预配置约 40 个） | 约 20 个有结构化协议的 agent |
| **在哪里能用** | 本机、SSH、WSL、远程 Orca Server | 本机 macOS / Linux / Windows、远程 Orca Server；**WSL 和 SSH 只能用「终端聊天」**（见 3.3） |
| **主要代码** | `shared/agent-launch/`、`main/agent-hooks/`（约 2.5 万行）、`main/daemon/`（约 5.9 万行） | `main/claude/structured`、`main/codex/structured`、`main/acp/`（约 3.8 万行）、`main/native-chat/`（约 16 万行） |

## 2. CLI 模式

### 2.1 启动

- **agent 目录**（`src/shared/agent-launch/catalog/tui-agent-config.ts`）：约 40 个 agent，每个一条配置。最简单的只有一两行（检测命令 + 交任务方式），复杂的有 25 个以上可选项，见 2.2。
- **检测**：在 PATH 里找检测命令及其别名；有的还要求别的命令也在。
- **权限**：新启动时默认带上各 CLI 的「跳过权限」参数：Claude 的 `--dangerously-skip-permissions`，Codex 的 `--dangerously-bypass-approvals-and-sandbox`，Gemini、Cursor 等的 `--yolo`。文档提醒：worktree 只是隔离的 checkout，不是安全沙箱。可以在设置里改成 Manual。
- **预先信任**：对 Claude、Codex、Cursor 等，Orca 在启动 PTY 前先写好「信任此文件夹」的记录，免得第一次启动时弹出的信任菜单吞掉贴进去的任务。
- **终端由独立的 daemon 持有**（`src/main/daemon/`）：app 关掉、重启，agent 都不中断。

### 2.2 交任务

- **方式**（`promptInjectionMode`）：`argv`（命令行参数）、`flag-prompt`、`stdin-after-start`（启动后再输入）等 6 种。
- **草稿**：能用原生参数的用原生参数，比如 Claude 的 `--prefill`；否则启动后贴进去。
- **贴进去的难点**，都写成了配置项，很多项的注释带着 issue 号：
  - 什么时候算输入框就绪：每家有自己的「就绪标记」，比如 `claude-composer-prompt`、`codex-composer-prompt`，还有就绪等待的超时；
  - 回车按下去没生效要重按：`submitRetryDelayMs`、`submitRetryBudgetMs`；
  - 多行贴入要等：`submitLineSettleMsPerLine`；
  - Windows 上 Shift+Enter、Ctrl+Enter 的编码；
  - 有的 agent 会把终端颜色查询的回复当成输入。
- Claude 只照「你打的字」行事，所以派任务时要先打一行引导语再贴（`pasteNeedsTypedRequest`）。

### 2.3 状态

- **hook 为主**：Orca 在各 agent 的全局设置里装 hook，hook POST 到本机 hook server。hook 只在带 Orca 环境变量的终端里生效。hook 的地址写在磁盘上（`{userData}/agent-hooks/endpoint.env`），每次调用都重新读，所以 Orca 重启后，长时间运行的 agent 也能找到新的 server。
- **终端输出补充**：
  - OSC 7501：agent 自己往终端里写状态；
  - 终端标题：比如 Claude 标题里的 `✳`。
  - 优先规则：hook 优先；hook 没装、关掉了，或者在一个已经过去的状态上沉默 2 分钟，才用 OSC 7501。OSC 7501 的附加信息（进度、一行消息）始终显示，但不决定状态。
- **显示**：转圈 = 工作中，琥珀色问号 = 等你（权限或输入），绿色 = 完成，红点 = 卡住、中断或失败，灰点 = 空闲，没有标记 = 普通 shell。

### 2.4 审批

- 默认跳过（见 2.1）。
- 选 Manual 时：**Claude** 的 PermissionRequest hook 会被 Orca 挂起，显示成卡片，你回答后写回；**Codex** 在它自己的终端里问。
- 限制：Windows、WSL、SSH 上 hook 的回答到不了 Claude；Claude 有些检查只能由终端前的人批准。

### 2.5 重启、休眠、历史

- **重启**：打开的 worktree、标签和分屏、每个终端的回滚（包括 Orca 关着时的输出）、聚焦的标签都会恢复。运行中的 agent 由 daemon 持有，Orca 重新打开后接回去（warm reattach）。机器重启或 daemon 崩溃时，agent 进程没了，但布局和最后的回滚还在。
- **休眠**（实验功能，默认关）：agent 完成、标签不可见、没有新输入、空闲超过 30 分钟（默认）、没有未结束的编排任务和子 agent，才停掉终端；回来时用 agent 的恢复命令接着原会话。只对能恢复会话的 agent 生效：Claude、Codex、Gemini、Antigravity、OpenCode、Pi 等 11 个。
- **会话历史**：扫描各 CLI 留在磁盘上的 transcript，列在侧栏；点「Resume」在新终端里运行 agent 的恢复命令，cwd 和会话不变。

### 2.6 协作

- `orca orchestration` 命令 + skill：主导者用 `worker-start` 派活，然后结束自己的回合；worker 用 `ask` 提问、用 `worker_done` 交结果。
- 唤醒：agent 空闲时，Orca 往它的终端里输入「You have N orchestration messages. Run `orca … check`」并回车；投递不了就留在信箱，下次空闲再送。
- 已知问题：这个提示对心跳和状态消息也发，而且一直重复，大部分 token 花在这上面（[#26767](https://github.com/stablyai/orca/issues/26767)）。

## 3. Chat 模式

### 3.1 三种协议

| agent | 协议 | 代码 |
| --- | --- | --- |
| Claude | Claude Agent SDK（`@anthropic-ai/claude-agent-sdk`） | `src/main/claude/structured/` |
| Codex | `codex app-server` | `src/main/codex/structured/` |
| Grok、OpenCode、Antigravity、Copilot、Kimi、Cursor、Hermes、Kiro、Goose、Auggie、Gemini、Droid、Kilo、Cline、Devin、Qwen、dsh 等 | ACP：每个 agent 一个启动说明（如 `dsh --profile acp`）+ 一个**方言文件**（`src/main/acp/acp-dialects/`）处理各家差异 | `src/main/acp/` |
| Pi | 看起来是 Pi 自己的 RPC 模式（`main/pi/rpc-runtime-metadata.ts`），没细看 | `src/main/pi/` |

各 agent 还有自己的最低版本要求，例如 Copilot CLI 1.0.88、Kimi Code 2.5.0、Gemini CLI 0.68.0、Kiro CLI 3.1.0。

### 3.2 功能

- 对话记录、输入框、排队的后续消息、子 agent 视图、斜杠命令和 skill、行内图片。
- **Fork**：从某条回复分出一个新聊天（同 worktree、agent、模型、权限）；`/btw`、`/side` 在旁边开一个「侧聊」，原聊天继续跑。
- **Plan 模式**：Claude 和 Codex 用 `/plan`，对下一个新回合生效。
- **权限**：设置里给 Claude、Codex 选 Manual / Auto / Yolo，其他 agent 选 Manual 或 Yolo。Codex 聊天还有 Ask / Approve for me / Full access：Ask 模式下工作区只读，直到 Codex 请求编辑；Codex 自动审查拒绝时，Orca 解释原因并提供「Approve once」。
- **环境变量**：「Use your shell environment」默认开，聊天拿到登录 shell 的变量；关掉后只传指定的变量。
- **重启后自动恢复**：新安装默认开，老用户保持原选择。从代码看，daemon 也能持有聊天 agent 的进程（`daemon-provider-relay-protocol.ts`、`acp-kept-session.ts`），所以聊天也能跨重启接上。
- **删除**：可以永久删除一个聊天；删除运行中的聊天会停掉它，但它启动的 worker 继续跑。
- **会话日志**（`native-chat/agent-session-journal/`）：聊天的状态存在 Orca 自己的数据库里，不靠 CLI 的 transcript。

### 3.3 终端聊天（老的形式）

agent 实际跑在终端里，Orca 读它写在磁盘上的 transcript，显示成聊天记录。WSL、SSH 和不支持结构化聊天的 agent 用这种。已有的终端聊天保持原样，改设置不会转换它们。

## 4. 两种模式之间切换

- **每个 agent 选一种**：设置里每个已安装的 agent 有「Chat | CLI」开关，还有一个全局默认。
- **首次引导默认选 Chat**；老用户保持原来的选择；已有的对话保持原来的形式。
- **复制过去继续**（原对话不变）：
  - 在会话历史里，「Resume in New Chat」把 CLI 对话复制到新聊天，「Resume in New Terminal」把聊天复制到新终端（比如把 Claude 或 Codex 的聊天变成新的 CLI 会话）；
  - 右键标签：聊天标签上「Continue in terminal」，终端标签上「Continue in chat」。
  - 能不能复制取决于 agent、对话和运行的机器。

## 5. 取舍

| | CLI 模式 | Chat 模式 |
| --- | --- | --- |
| **好处** | 什么 CLI 都能接；画面就是官方的，新功能不落后；agent 在 daemon 里，跑得稳 | 状态准（协议直接说）；Orca 能做 fork、侧聊、排队、审批卡片；界面统一，对新用户友好 |
| **代价** | 状态靠 hook 和终端输出，边界情况多（误报「需要注意」#13600、通知太多 #4375）；交任务要处理就绪、回车、编码等一堆怪癖；输入法、滚动等终端问题多 | 每个 agent 要跟着协议版本走（ACP 也要方言文件）；功能可能落后于官方 CLI；WSL、SSH 用不了 |

**Orca 的方向**：新用户默认 Chat；CLI 保留给想看原生画面、或者 agent 没有结构化协议的情况。

## 6. 对 C3Code

1. **决定 D 的结构和 Orca 一样**：终端运行 + 可选的聊天运行，聊天视图用 Claude SDK、Codex app-server、其他走 ACP。不用改方向。
2. **[ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md) 第 1 节有两处要更新**：
   - 「Claude 用 stream-json」不准确：Orca 的 Claude 聊天用的是 **Claude Agent SDK**（SDK 内部和 CLI 之间才是 stream-json）。C3Code 现有的 claude-bridge 也用 Agent SDK，所以一致。
   - 「默认终端视图（同 Orca）」**已经过时**：Orca 现在**首次引导默认 Chat**。C3Code 默认用聊天，已定（见下）。
3. **值得学的**：
   - 两种模式之间「复制过去继续」，原对话不动；
   - 聊天状态存在自己的日志里，不靠 CLI 的 transcript。C3Code 的事件存储本来就是这样。
4. **要避开的**：CLI 模式交任务的那堆怪癖。C3Code 只在假 CLI 测试能重现时才加对应的配置项（见上次「接入更多 agent」的讨论）。

**你的决定（2026-12-08）：默认聊天**。
- C3Code 默认用聊天视图（现有的 bridge），终端视图可选，每个 agent 能单独切换。
- O1、O2 仍在 v0.1 里，只是不再是默认界面。
- 已写进 [ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md) 第 1 节和第 8 节。

## 7. 和 T3 Code 一起比

T3 Code 依据：源码 c2c02575 的 `docs/user/`（`terminal.md`、`permission-modes.md`、`portable-handoffs.md`、`updating.md`、`providers-acp.md`、`outside-agents.md`、`cli.md`）。

**一句话**：T3 Code **只有 Chat 模式**。它的终端是给人用的 shell，不是跑 agent 的地方；Orca 两种都有。

### 7.1 总表

| | Orca CLI 模式 | Orca Chat 模式 | T3 Code |
| --- | --- | --- | --- |
| **agent 怎么跑** | 官方 CLI 在 PTY 里 | 协议：Claude Agent SDK、`codex app-server`、ACP（约 20 个） | 协议：10 个内置 driver（Claude Agent SDK、`codex app-server`、Cursor SDK、`opencode serve`、`pi --mode rpc`、`muse serve`、几家 ACP）+ ACP Registry |
| **界面** | agent 自己的终端画面 | Orca 的聊天界面 | T3 的聊天界面（Web、桌面、手机） |
| **终端是什么** | 就是 agent 本身 | 不需要 | 给人用的内置终端（每个 5,000 行 / 8 MiB 回滚，重连保留）；agent 的命令一般不在这里跑（Devin 例外）；`t3 triage` 会在你的终端里启动 Claude、Codex 或 Antigravity |
| **状态** | hook + OSC 7501 + 标题 | 协议事件 | 协议事件 |
| **权限** | 默认跳过；Manual 只有 Claude 能显示卡片 | Manual / Auto / Yolo（Codex 另有 Ask / Approve for me / Full access） | Supervised / Auto-accept edits / Auto / Full access（默认 Full access）；不支持的模式退回 Supervised；管理员策略能限制可选模式；子 agent 的审批显示在主对话里 |
| **换 agent、跨模式** | 「Continue in chat」复制过去 | 「Continue in terminal」复制过去 | 对话中途换 provider：按预算挑历史（默认 16k token）交给新 agent，省掉的部分 agent 可以用工具按需读 |
| **重启后** | daemon 持有 agent，重新接上；机器重启后只剩布局和回滚 | 自动恢复（新安装默认开） | 「重启后继续」默认开：更新、崩溃、**机器重启**后自动恢复进行中的对话；等你审批或回答的不恢复；连续崩溃 3 次停下等你 |
| **外部 agent 进来** | `orca orchestration` 命令给 agent 用 | 同左 | T3 自己是 MCP server：终端里的 Claude Code、Codex，ChatGPT 都能连进来派活；本机还有 `t3 thread start/send` |
| **能接的 agent** | 任何 CLI（约 40 个预配置） | 约 20 个 | 10 个内置 + ACP Registry |
| **在哪里** | 本机、SSH、WSL、远程 Orca Server | 本机、远程 Orca Server（WSL、SSH 用终端聊天） | 服务端可以在任何机器；Web、桌面、手机都连同一个服务端 |

### 7.2 核心区别

1. **T3 押 Chat，Orca 两边都押**。
   - T3：一个 agent 一个 driver，自己维护协议适配（Codex 的适配大约 6.8 万行）；agent 没有结构化协议就接不进来。
   - Orca：没协议的 agent 也能用 CLI 模式接；代价是 CLI 模式那一堆交任务和状态判断的怪癖。
2. **重启恢复的方式不同**。
   - Orca CLI：进程一直活着（daemon），恢复靠「接回去」；机器重启就没了。
   - T3 和 Orca Chat：状态在自己的存储里，恢复靠「重新开会话 + 补历史」；机器重启也能继续。T3 还写清楚了哪些不自动恢复（等审批的、连续崩溃的）。
3. **换 agent**：Orca 是「复制过去」，原对话不动；T3 是同一个对话里换 provider，按 token 预算挑历史。T3 的规则更细（原始请求和最近几轮优先，你的新消息不截断）。
4. **权限**：T3 的档位更多，而且写清每家退回到哪一档；Orca CLI 模式基本只有「跳过」和「Claude 卡片」两种。
5. **对外**：T3 把自己做成 MCP server，让外面的 agent 来用它；Orca 给 agent 一个命令行。

### 7.3 对 C3Code（默认聊天之后）

| 学谁 | 什么 | 落到哪一步 |
| --- | --- | --- |
| T3 | 重启后继续的规则：默认开；等审批、等回答的不自动恢复；连续崩溃 N 次停下 | R3「结果未知」已经覆盖「不自动重试副作用」；规则写进 R3 的测试 |
| T3 | 每种权限模式写清每家 agent 退回到哪一档，界面上照实显示 | O6，和守护命令的「挡不住」一样标出来 |
| T3 | 换 agent 时历史按预算挑，原始请求优先，新消息不截断 | v0.1 之后；v0.1 先只做 Orca 式「复制过去继续」 |
| Orca | 终端视图可选、能切换；agent 在 ptyd 里，界面重启不中断 | O1、O2 |
| Orca | 没有协议的 agent 用终端模式接 | O3、O4（`c3code.yaml` 自己加 agent） |
| 都不学 | T3 的 driver 越写越大；Orca CLI 模式的交任务怪癖 | 只在假 CLI 测试能重现时加配置项 |
