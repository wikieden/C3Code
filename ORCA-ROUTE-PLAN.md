# 照 Orca 的路线接入 agent：计划和通过条件

> 日期：2026-12-08。状态：**第 7 节的决定已定（2026-12-08，见第 8 节）**；步骤开始前等你说开始。**2026-12-21：O1–O8 都做完了**，O8 的四次真实运行都通过（[O8-REPORT.md](O8-REPORT.md)）；第 4 节第 6 条还要在最后的代码上再跑一遍。
> 你的决定（2026-12-08）：「对接 agent 方式上我更希望像 orca 那个技术路线」；路线选**完全照 Orca**（不是混合）；**权限默认完全访问**（同 Orca）。
> 和 M3–M8 一样，**先写通过条件再做**。依据：Orca 源码（MIT，2026-12-08 读的版本）、[mechanisms-orca-vs-t3.md](mechanisms-orca-vs-t3.md)、[release-plan.md](release-plan.md) 2（原本的 v0.7「终端 agent」）。
> **写这份计划时没有改代码、没有安装包，也没有启动 agent。**

## 0. 要回答的问题

1. Claude 和 Codex 作为终端里的官方 CLI 运行时，C3Code 能不能完成现在的流程：目标 → 计划 → 并行执行 → 审阅 → 合并 → 保存分支？
2. 只靠 hook、终端输出和 `c3code` 命令，C3Code 能不能可靠地知道每个 agent 在做什么、什么时候空闲？
3. 关掉 C3Code 界面或 server，终端里的 agent 会不会继续运行，重新打开后能不能接上？
4. 默认完全访问时，C3Code 还保证什么、不再保证什么？用户能不能看清楚？

## 1. Orca 的做法，C3Code 照着做

| 部分 | Orca | C3Code 照做 |
| --- | --- | --- |
| **运行 agent** | 每个 agent 是用户装好的官方 CLI（`claude`、`codex` …），在真实终端（PTY）里运行；终端由独立的 daemon（node-pty）持有，app 重启不影响 | 新增 `apps/ptyd`：独立 daemon，持有所有 PTY；server 和桌面 app 通过本机 socket 连接它。agent 用自己的登录，C3Code 不再给它传 key |
| **界面** | 每个 agent 可选「Chat」或「CLI」；**新用户首次引导默认选 Chat**。Chat 用协议（Claude 用 Agent SDK，Codex 用 app-server，其他走 ACP）；CLI 显示 agent 自己的终端画面。详见 [ORCA-MODES.md](ORCA-MODES.md) | 现有的 bridge 作为「聊天视图」，**默认**；Web 界面加终端视图（xterm.js），可选，同 Orca |
| **交任务** | 第一条用命令行参数（`claude -- "<任务>"`）；之后用 bracketed paste 贴进终端，50 ms 后发回车；草稿用 `--prefill` | 照做 |
| **知道状态** | 在 agent 的全局设置里装 hook：`~/.claude/settings.json`、`~/.codex/hooks.json`（并在 `~/.codex/config.toml` 写信任记录）。hook 把事件发到本机的 hook server；只有带 `ORCA_PANE_KEY`、端口和 token 的终端里才生效，其他地方什么都不做。没有 hook 时读终端输出里的 OSC 7501 | 照做：环境变量改名 `C3CODE_PANE_KEY`、`C3CODE_HOOK_PORT`、`C3CODE_HOOK_TOKEN`；改之前先备份原文件（同 Orca 的 `hooks.json.pre-orca`）；卸载时移除。**要改你的全局设置，见决定 A** |
| **审批** | 默认完全访问，没有审批。选「询问」时：只有 Claude 的 PermissionRequest hook 能被 Orca 挂起并回答，显示成卡片；Codex 在自己的终端里问 | 照做。默认完全访问；「询问」模式下 Claude 的请求进 C3Code 的审批卡片，Codex 在终端里问 |
| **协作** | `orca` 命令 + skill 文档；消息存在信箱（SQLite）；agent 空闲时，Orca 往它的终端里输入一行「You have N orchestration messages. Run `orca … check`」再回车 | `c3code` 命令 + skill 文档 + 信箱，**替换现在的 MCP 协作工具**；投递方式同 Orca |
| **默认设置** | 聊天（首次引导）；完全访问 | 照做（默认视图 2026-12-08 改，见第 8 节） |

**复用 Orca 的代码**：Orca 是 MIT 许可证，可以复制它的代码，但要保留它的版权声明（放进 `THIRD-PARTY-NOTICES.md`，复制的文件头注明来源）。复制前先看那部分代码依赖的模块，只搬需要的。

## 2. 和已有决定冲突的地方（要你确认）

1. **全局设置**：照 Orca 要写 `~/.claude/settings.json`、`~/.codex/hooks.json` 和 `~/.codex/config.toml`。你之前说过不要改 `~/.codex`（和 agy、dsh 的设置）。见决定 A。
2. **完全访问**：默认完全访问后，C3Code 不再保证「每次写文件都经过批准」（M8 测过的那一条）；agent 也能改它的 worktree 以外的文件。worktree、范围检查、合并前的 diff 审阅和保存到新分支仍然有效。[docs/limitations.md](docs/limitations.md) 要写清楚。我在你的机器上做真实运行时，用完全访问仍然每次先问你。
3. **登录方式**：agent 用你自己的 CLI 登录（订阅）。这正是 M8 §6 第 1 项要问 Anthropic 的事；M8 定的「Claude 默认用 API key」在这条路线下要改。给 Anthropic 的信（[M8-QUESTIONS.md](M8-QUESTIONS.md)）要加上这种用法。
4. **版本计划**：这原本是 v0.7。见决定 B。
5. **dsh 和 Antigravity**：Orca 两个都支持（Antigravity 靠读它的终端画面回答确认框）。见决定 C。

## 3. 步骤

| 步骤 | 内容 | 自动化测试 |
| --- | --- | --- |
| **O1 PTY daemon** | `apps/ptyd`：开、写、改大小、关终端；保留最近的输出供重新连接；server 和 app 重启后终端还在 | 用 `/bin/sh` 和假 agent 脚本：重启 server 后输出连续、进程还在 |
| **O2 终端视图** | Web 界面用 xterm.js 显示每个 agent 的终端；可以直接输入；键盘可达，同 M7 | Playwright：输入、滚动、重新连接；axe 无违规 |
| **O3 启动和交任务** | 在 agent 的 worktree 里启动 `claude` / `codex`；第一条用参数，之后用 bracketed paste | 假 CLI 记录收到的参数和输入 |
| **O4 hook 和状态**（2026-12-16 完成，还没有真实安装） | hook 脚本、本机 hook server（token）、安装/备份/卸载、OSC 7501 后备；状态标明来源（hook 还是终端输出） | 假 CLI 调 hook；不在 C3Code 终端里时 hook 什么都不做；已有的用户 hook 保持不变 |
| **O5 协作** | `c3code` 命令（发消息、查信箱、提交结果、请求审阅）+ skill 文档 + 信箱；空闲时投递提示行 | 假 agent 完成主导 → 执行 → 审阅的完整流程 |
| **O6 审批（询问模式）** | Claude 的 PermissionRequest hook 挂起 → C3Code 卡片 → 回答 | 假 Claude：允许、拒绝、超时 |
| **O7 桌面 app** | app 管理 ptyd；退出时问是否停止 agent（同 Orca）；选继续时 server 也留在后台（2026-12-18 决定） | 打包后的 app e2e |
| **O8 真实运行** | Claude 主导 Codex、Codex 主导 Claude，各 2 次（花钱或用订阅额度，**每次先问你**） | 同 M8 的检查项，去掉「每次写文件都经过批准」，加上「聊天视图里看得到全过程，切到终端视图也看得到」（第 8 节） |

## 4. 怎样算通过

1. O8 的 4 次真实运行全部通过，失败如实记录。
2. 重启界面、server 或桌面 app，终端里的 agent 都不中断，重新打开后能接上（O1、O7 的测试）。
3. hook 只在 C3Code 的终端里生效；装之前的用户设置原样保留，卸载后恢复（O4 的测试）。
4. 状态都标明来源；hook 不可用时界面说明原因。
5. docs/install.md 和 limitations.md 写清楚：完全访问的含义、改了哪些全局文件、怎样卸载。
6. 本机检查和 e2e 在 Node 26 和 24 上都通过。

## 5. 什么时候停下来问你

- 每次真实运行前；重试超过 2 次；
- 要写你的全局设置文件之前（第一次安装 hook），即使决定 A 已经同意；
- 发现 Claude 或 Codex 的条款不允许这种用法；
- 要删除或替换现有的 bridge、MCP 协作工具之前（决定 D）。

## 6. 风险

| 风险 | 处理 |
| --- | --- |
| CLI 升级改了 hook 格式或终端行为 | 固定测试过的版本；升级先跑假 CLI 测试（同 release-plan 4.5） |
| 靠猜判断空闲出错，消息投递时 agent 正在输入 | 同 Orca：只在 hook 报告空闲时投递；投递不了就留在信箱，不丢 |
| 完全访问下 agent 改了 worktree 以外的文件 | 合并前检查范围（M6 已有）；limitations.md 写明；真实运行用临时目录 |
| 全局 hook 和你自己的 hook 冲突 | 只加 C3Code 自己的条目，不改别人的；改前备份 |

## 7. 你的决定

| 决定 | 选项 | 建议 |
| --- | --- | --- |
| **A. 全局 hook** | ① 照 Orca 写 `~/.claude/settings.json` 和 `~/.codex`（先备份，可卸载）；② Claude 用每次启动的 `--settings`，Codex 用 C3Code 自己的 CODEX_HOME，不碰全局 | **①**：你选了完全照 Orca。这会改变你之前「不改 `~/.codex`」的规定，所以单独确认 |
| **B. 放在哪个版本** | ① v0.1 按现在的样子（bridge）收尾，这条路线做成下一个里程碑 M9，原来的 M9–M11 顺延；② v0.1 等这条路线做完再发布 | **①**：v0.1 已经通过检查，只差 Anthropic 的回信和 API key 运行；这条路线是大改动 |
| **C. dsh 和 Antigravity** | ① 第一版只做 Claude 和 Codex，dsh、Antigravity 之后再接；② 一起做 | **①**：先把两个主要 agent 做稳 |
| **D. 现有的 bridge 和 MCP 协作工具** | ① bridge 保留为聊天视图，MCP 协作工具换成 `c3code` 命令后删除；② 都保留，两种方式并存 | **①**：同 Orca，只有一套协作方式 |

## 8. 你的决定（2026-12-08）

- **A**：照 Orca 写全局 hook（`~/.claude/settings.json`、`~/.codex/hooks.json` 和 `~/.codex/config.toml` 的信任记录），先备份，可卸载。这取代你之前「不改 `~/.codex`」的规定，只限 C3Code 自己的 hook 条目；第一次安装前我仍然再问你一次（第 5 节）。
- **B**：**v0.1 等这条路线做完再发布**（不是建议的 ①）。所以 v0.1 的发布条件要加上第 4 节，原来的 v0.7「终端 agent」提前进 v0.1；release-plan.md 和 next-versions-plan.md 要跟着改。
- **C**：第一版只做 Claude 和 Codex；dsh、Antigravity 之后再接。
- **D**：「do as orca」：同 Orca。bridge 保留为可选的聊天视图；协作改用 `c3code` 命令 + skill + 信箱，MCP 协作工具换完后删除（删除前仍按第 5 节问你）。
- 另外：权限默认完全访问（同 Orca）。
- **默认视图**（2026-12-08，你选「默认聊天」）：原来写「默认终端视图（同 Orca）」，但 Orca 现在首次引导默认 Chat（见 [ORCA-MODES.md](ORCA-MODES.md)）。改为：
  - 默认聊天视图（现有的 bridge）；终端视图可选，每个 agent 能单独切换；
  - O1、O2 仍在 v0.1 里（决定 B 不变），只是不再是默认界面；
  - O8 的检查项「终端视图里看得到全过程」改为「默认的聊天视图里看得到全过程，切到终端视图也看得到」。

**2026-12-16 更新**（见 [AFTER-O4-PLAN.md](AFTER-O4-PLAN.md) 第 5 节，以那里为准）：
- **D 改了**：MCP 协作工具不删除。对话里的 agent 继续用 MCP，终端里的用 `c3code` 命令，规则只有一套。
- **默认视图改了**：每个 agent 在启动前选对话或终端，v0.1 里运行中不能切换。O8 分别检查两种运行方式，不再检查切换。
- **守护命令**：默认清单是推送到 main 或 master、强制推送、`terraform apply`、`terraform destroy`，你可以增减。Codex 0.174.0 的源码里 `PreToolUse` hook 能阻止命令，已在真实的 Codex 上确认（O6，2026-12-18）：第 9 节 O6 的「Codex 挡不住」不对，两家都能挡住。
- O5 之前先做 O4 的真实检查。

## 9. 结合 T3 Code 和 Orca 后加的要求（2026-12-08 批准）

你批准了 [COMBINED-DESIGN.md](COMBINED-DESIGN.md) 的决定 E–H（见那份文档第 6 节）。下面的要求加进各步骤的测试，也是 v0.1 发布条件（第 4 节）的一部分：

| 步骤 | 加的要求 | 加的测试 | 起因 |
| --- | --- | --- | --- |
| **O1** | 每个终端的输出缓冲固定大小；agent 启动失败最多重试有限次，之后出卡片；不轮询 git（文件监听 + 回合结束时查一次） | 长跑测试：10 个假 agent 跑 1 小时，总内存不超过基线 10%，进程数有上限；启动失败不循环 | Orca #12728、#19768、#53209 |
| **O2** | 终端输入：组合输入法、Cmd+Q、全屏 TUI 滚动 | Playwright：韩文或日文组合输入不丢字、不换行（不测中文）；Cmd+Q 在终端获得焦点时有效 | Orca #8038、#20837、#16137 |
| **O3** | 核心只依赖 hook 事件、终端退出和 git 状态，不解析 agent 的输出格式 | 假 CLI 输出任意格式，流程照常 | T3 每个 provider 一类 bug |
| **O4** | hook 事件先写成带来源的事实；自动批准后不报「需要注意」；**C3Code 不打开 agent 的登录文件**（`~/.claude.json`、`~/.codex/auth.json` 等） | 过期事件被拒绝（R1）；自动批准场景不出提醒；文件访问记录里没有登录文件 | Orca #13600、#10572；T3 2026-11 遥测事件 |
| **O5** | 消息分「要处理」和「只记录」；只有前者、只在 hook 报告空闲时提示，同一批未读只提示一次；审阅意见可以带文件和行号发回 worker | 10 个心跳 → 提示 0 次；1 个「完成」→ 提示 1 次；行评论送达 | Orca #26767 |
| **O6** | **守护命令**（决定 G）：完全访问下，清单里的命令仍要批准；Claude 和 Codex 都用 PreToolUse hook 挡住（原来写「Codex 挡不住」，O6 确认能挡住） | 假 Claude 调守护命令：出卡片；拒绝后不执行 | Orca #13081 |
| **O7** | Electron 主进程不做重活 | 桌面 e2e：server 或 ptyd 忙时窗口仍然响应 | Orca #53209 |
| **docs** | 不做任何遥测（决定 H）；全局 hook 改了哪些文件、怎样卸载；支持范围：Claude + Codex、macOS、本机 | 检查 server 和 app 没有对外发统计的代码 | T3 #4123 |

## 10. dsh 的终端模式（2026-12-08 决定）

见 [DSH-COMBINATION.md](DSH-COMBINATION.md) 第 7 节：
- dsh 照 Orca 接入：`dsh-tui` 在终端里跑，状态走 dsh 的 Claude 兼容 hook 桥，复用 O4 的 hook 脚本；
- 安装时改 `~/.dsh/cordis.patch.yml` 里 C3Code 自己的带标记区域，并往各 profile 装 hook 包；先备份，可卸载，第一次安装前问你；
- 排在 Claude、Codex 之后（决定 C）；v0.1 里 dsh 继续用 ACP 当执行 agent。
