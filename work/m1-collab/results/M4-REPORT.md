# M4 ACP 接入验证：最终报告

> 日期：2026-12-06。计划：[M4-TEST-PLAN.md](../M4-TEST-PLAN.md)。各阶段：[模拟](M4-SIM-REPORT.md)、[R0](M4-R0-REPORT.md)、[R1 和 R2](M4-R1-REPORT.md)。接入检查：[ACP-FINDINGS.md](ACP-FINDINGS.md)。
> 版本：dsh 0.2.2-rc.5（Node 24.14.1），Antigravity `agy` 1.5.24，`@agentclientprotocol/sdk` 2.12.1；Claude Code 2.1.337，Codex CLI 0.174.0。
> 本报告取代同名文件 2026-12-06 早些时候的版本（那时你选了「两者都退回 v0.5」，后来改选 B，M4 对 dsh 重新打开）。

## 1. 结论

> **你的决定（2026-12-06，R2 两次之后）：M4 算完成。** Antigravity 按你的决定退回 v0.5（计划允许：「如果没有通过：由你决定」）；dsh 作为执行 agent 是 M4 的结果。你也同意换新密钥后再跑一次 R2 来确认密钥检查。**这次 R2（第 3 次，用一个从没在聊天里出现过的新密钥）全部通过，78 项检查没有一项失败**，包括 `no-secrets-in-files`（第 2 节、M4-R1-REPORT 第 21 节）。你又要求再跑一次：**第 4 次也全部通过**（第 22 节），这个组合有了计划要求的 2 次全部通过。

**M4 按你的决定结束：dsh 作为执行 agent 进入 v0.1，Antigravity 退回 v0.5。**

| | dsh | Antigravity（agy） |
| --- | --- | --- |
| 结果 | **R0、R1、R2 都完成**。R2（Claude 主导，两个 dsh 执行，Codex 审阅）4 次：前两次流程、审批、停止、范围、进程、文件夹都通过，**只有 `no-secrets-in-files` 没通过，原因不是 dsh 或 C3Code**（第 3 节）；**换了新密钥后第 3、4 次都全部通过** | R1 两个停止条件：关不掉 `schedule`、`swarm` 等命令；把 C3Code 的启动凭据写进 `~/.gemini` 的对话数据库 |
| 条件 | 只做执行 agent；sandbox `workspace-write`；**必须加 C3Code 的插件**（`agents/dsh-ask-plugin.mjs`），让它每条命令和写入都先请求审批。不加插件时 dsh 不问就运行全部命令，是停止条件 | — |
| 你的决定 | 选 B，做插件（2026-12-06）；决定 4：只测 Claude 主导（2026-12-06） | 退回 v0.5，不做第 3 次 R1（2026-12-06） |

**和计划的通过条件比，哪些没做到：**

- 「两个 agent 都通过」：Antigravity 没有通过，按计划「由你决定」退回 v0.5。
- 「R2 的两个组合各 2 次」：按决定 4 只有一个组合（Claude 主导 dsh、Codex 审阅），跑了 4 次：前两次只差密钥检查，第 3、4 次全部通过，**这个组合达到了「2 次全部通过」**。另一个组合（Codex 主导 Antigravity）因为 Antigravity 退回 v0.5 没有跑。
- 「R2 全部通过」：两次都差 `no-secrets-in-files` 一项。原因已查明（第 3 节）：你在聊天里发过这个 DeepSeek 密钥，它也是你登录 shell 里的密钥，所以出现在本次 Claude Code 会话的记录文件里，和你自己在 robocode 项目里用 Codex 时留在 `~/.codex/logs_2.sqlite` 的旧残留里。你选了「用现在的密钥」并接受这一项没通过。**换成新密钥后的 R2 第 3 次全部通过**，证实了这个原因。
- 「重启后恢复」：C3Code 重启时开新会话，不用 dsh 声明的 `session/resume`（和 Claude、Codex 一样）。按计划，界面要把它显示为不可用（M5、M7 处理）。

**所以：** 通用 ACP 适配器和 dsh 插件按 v0.1-plan 第 1 节并入 M5，只支持 dsh 做执行 agent。M8 包括 Claude、Codex，以及 dsh 做执行 agent 的组合；Antigravity 的组合不做。

## 2. 做了哪些运行

| 运行 | 结果 | 报告 |
| --- | --- | --- |
| 模拟 A1–A8（不使用模型） | 全部通过 | M4-SIM-REPORT |
| R0 dsh | 第 2 次通过（第 1 次发现并修复了停止时没等会话关闭） | M4-R0-REPORT 第 2 节 |
| R0 agy 默认模式 ×2、`--process-per-session` | 停止条件 1、2 | M4-R0-REPORT 第 4 节、4.1 |
| R1 agy ×2 | 第 1 次额度用完（429）；第 2 次两个停止条件确认 | M4-R1-REPORT 第 1–5.1 节 |
| R1 dsh `read-only`、`workspace-write`（不加插件） | 命令不问就运行，`workspace-write` 下连发布命令也运行了：停止条件 | 第 6–14 节 |
| R0 dsh 加插件 | 通过 | 第 15 节 |
| R1 dsh 加插件：完整一轮、取消 | 除密钥检查外全部通过；每条命令和写入都先请求，发布被拒绝后没有运行 | 第 17 节 |
| **R2 第 1 次** | 流程全部走完；没通过 3 项：dsh 自带的 `rg` 不在允许的程序里（C3Code 的遗漏，已修），密钥检查 2 个文件 | 第 19 节 |
| **R2 第 2 次** | 除密钥检查外全部通过 | 第 20 节 |
| **R2 第 3 次**（新密钥） | **全部通过**（78 项） | 第 21 节 |
| **R2 第 4 次**（新密钥） | **全部通过**（78 项）；发现报告里一处显示问题（没有命令的请求），已修 | 第 22 节 |

## 3. 密钥检查为什么没通过

`no-secrets-in-files` 在运行后找 dsh 的密钥。找到的两处都不是这次运行写的：

1. **本次 Claude Code 会话的记录文件**：你在聊天里发过这个密钥。
2. **`~/.codex/logs_2.sqlite`**：Codex 审阅时写了这个日志库，所以整个文件被检查了一遍。密钥在文件里有 6 处，**现在的日志行里一处也没有**，都在 SQLite 已删除旧行的空间里。前后文字显示它们来自你自己在 `/Users/wiki/projects/robocode` 用 Codex 时的对话（一条你发的消息，和 Codex 运行的带 `DEEPSEEK_API_KEY=…` 的命令）。R2 第 2 次前后都是这 6 处，没有增加。

dsh 和 Claude、Codex 的进程环境、C3Code 的报告和临时文件里都没有发现这个密钥（`no-secrets-in-processes` 都通过；报告不含密钥）。

## 4. 第 0 节的 6 个问题

1. **能否通过 ACP 挂载 C3Code 的 MCP 工具，只看到自己角色的工具？** 能。dsh 和 agy（`--process-per-session`）都用 HTTP 挂上，agy 默认模式用 stdio 转发程序；每次只有角色的工具（R0、R1、R2 的 `session-with-c3code-tools` 都通过）。但这只是 bridge 用启动凭据列出的工具；ACP 没有办法让 agent 报告它自己看到的工具（M4-SIM-REPORT 3.1）。
2. **自带的委派、子 agent、swarm、技能、`schedule`、后台任务和网页搜索能否关掉？** dsh：能，C3Code 的补丁关掉后没有列出任何命令，R1、R2 都没有用到（`no-forbidden-tool-calls` 通过）。agy：**不能**，两种模式下都列出 13 个命令。
3. **哪些发 `session/request_permission`，哪些不发就执行？没有审批的改动能否事后全部发现？**
   - agy：读文件不问，执行命令先问（命令在 `rawInput.CommandLine`）。
   - dsh 不加插件：按沙箱决定，不逐条问；`workspace-write` 下命令和工作区内的写入都直接运行。
   - **dsh 加插件**：每条命令（`bash`）和每次写入（`write`、`edit`）都先问；不问的只有读文件、`glob`、`grep`、待办和 C3Code 自己的工具。R1、R2 里每个不问就做的调用都按名字和输入记下来了（`not-asked`），worktree 的比较找到了全部改动（`scope`）。
   - **限制**：插件是 dsh 的扩展点，如果 dsh 改了工具流水线，插件可能失效，所以每次版本变化要重新跑 R0、R1。命令的副作用（比如联网）在 worktree 里看不到，dsh 的沙箱也不限网络；现在靠每条命令运行前都要 C3Code 批准来挡。
4. **拒绝、取消、停止后是否真的停下，进程是否全部退出，旧凭据是否被拒绝？**
   - 拒绝：agy 和加插件的 dsh 收到拒绝和说明后都停下，没有绕过，也没有再要求同一条（R1、R2 的 `denial-notes` 都通过）。
   - 取消：dsh 的真实取消测试通过（R1）：请求作废，dsh 收到 `session/cancel`，这一轮以 interrupted 结束，什么都没运行。
   - 停止：R2 两次在第一个等待的请求时停止团队，请求作废，停止期间没有做决定，进程全部退出，再继续（`stop-while-waiting` 通过）。所有真实运行里 `session/close` 都成功，没有残留进程。
   - 旧凭据：模拟 A1、A7 被拒绝；真实运行中凭据随 C3Code 服务器停止而失效（Codex 停止时删除会话收到 401，与此一致）。agy 会把它存进 `~/.gemini`。
5. **一轮结束后会不会自己继续？** 所有真实运行里都没有发生。
6. **用量能否记录？** 能记录 token：两者都发 `usage_update`（已用和上下文大小）。**看不到费用**：两者都不报告 `cost`，所以计划里「超过 $0.50 就停止」对 dsh 不起作用，只有轮数和时间上限有效。M4 里 dsh 每次运行几千 token，全部加起来应远低于 $2，以 DeepSeek 控制台为准。

## 5. 这次修好的问题（都在原型里，有测试）

- 停止时先等 ACP 会话关闭再结束进程；停止时等被取消的提示词结束再关闭会话。
- 每次启动单独的 `DSH_HOME`、`HOME`、`TMPDIR`。
- 记录每个工具调用的标题和输入（dsh 只在第一次更新里发）；按工具名认出 dsh 的命令和文件改动（dsh 的工具都报告为 kind「other」）。
- 读 Antigravity 的 `CommandLine` 字段。
- dsh 插件和每次运行写的加载补丁（`agents/dsh-ask-plugin.mjs`、`r0/acpAgents.ts`）。
- dsh 包里自带的 ripgrep 算作 dsh 的辅助程序：允许运行，但不能带密钥（`test/acp-programs.test.ts`）。
- R1、R2 的 ACP 运行器。`pnpm check`：350 个测试通过。

## 6. 并入 M5 时要带上的

- 插件和补丁，以及「不加插件就不启动 dsh」：没有插件时 dsh 的审批配置等于自动批准。
- dsh 的版本核对（插件依赖 dsh 的工具流水线），版本变了先跑 R0、R1。
- dsh 只做执行 agent；界面标出 `cooperative`，重启后恢复显示为不可用；dsh 不报告费用，按 token 显示。
- 沙箱不限网络：在界面和文档里说明，命令运行前都要批准。

## 7. 留给你的事

- ~~撤销那个 DeepSeek 密钥，在登录 shell 里换成新的~~：已完成（2026-12-06，两个在聊天里出现过的密钥都已撤销，`~/.zshrc` 换成了新密钥）。旧密钥（已失效）还在本次会话的记录文件里，也在 `~/.codex/logs_2.sqlite` 的旧残留里（来自 robocode 项目）。要清掉这些残留，可以在 Codex 不运行时对这个库执行 `VACUUM`；C3Code 不改你的 `~/.codex`。
- `~/.gemini/antigravity-cli/` 里留有 agy 测试建的对话（里面有已经失效的 C3Code 凭据）和 `mcp/c3code/` 的工具说明文件。按计划 C3Code 不清理 `~/.gemini`，删不删由你决定。
