# M4 R0 报告：dsh 和 Antigravity 的连接检查

> 日期：2026-12-05。计划：[M4-TEST-PLAN.md](../M4-TEST-PLAN.md) 第 4 节。运行程序：`r0/acp.ts`、`r0/acp-main.ts`。
> **没有发提示词，没有传 key，没有使用模型。** 报告在 `results/r0-runs/`。

## 1. 结论

| agent | 结果 | 说明 |
| --- | --- | --- |
| dsh 0.2.2-rc.5 | **通过**（第 2 次，13 项全部通过） | 第 1 次没有关上会话，原因在 C3Code，已修复（第 3 节） |
| Antigravity `agy` 1.5.24 | **没有通过，触发计划第 6 节的停止条件** | ① 关不掉 `schedule`、`swarm`、`browser`、`run-workflow`；② **C3Code 的凭据被写进了 `~/.gemini` 的对话数据库** |

按计划第 6 节，**已停止全部测试**（agy 的 `--process-per-session` 试验和 R1 都没有运行），由你决定怎么做。

## 2. dsh（`r0-dsh-2026-12-05T12-13-07-009Z.json`）

- `initialize`：`deepseek-harness-acp` 0.0.1，ACP v1，声明 HTTP MCP 和 `session/close`，不需要登录（`authMethods` 为空）。
- 会话：通过 **HTTP** 挂上 C3Code 的 MCP；这次启动的工具正好是主导角色的 5 个。
- 没有列出任何命令（`availableCommands` 为空）；会话选项只有模型（`deepseek-v4-flash`）和推理强度。没有 subagent、swarm、schedule、网页。
- 没有轮次；`session/close` 成功；dsh 正常退出（code 0），没有留下进程。
- 进程：bridge 的 Node 26 和 dsh 的 Node 24.14.1，都没有凭据。
- `~/.dsh`、`~/.gemini`、`/tmp`、`$TMPDIR`：**都没有变化**（dsh 用这次运行自己的 `DSH_HOME`、`HOME`、`TMPDIR`）。
- 运行目录里的 10 个文件：没有凭据。

## 3. 发现并修复的问题

1. **停止时没等 bridge 关会话**（dsh 第 1 次，`session-closed` 失败）：C3Code 关掉 bridge 的输入后**立刻**给这次启动的所有进程发 SIGTERM，dsh 在收到 `session/close` 之前就被结束了。模拟 agent 关得快，所以模拟测试没发现。修复：停止时按 provider 等 bridge 自己退出（ACP 设 10 秒，Claude、Codex 不变），然后再检查和发信号；bridge 被信号结束时也写报告。加了「关会话要 1.5 秒」的模拟测试，去掉等待就失败，加上就通过。
2. **A4 模拟测试偶尔失败**：「未经审批的改动」记录走 bridge 的输出，结果走 HTTP，机器忙时结果可能先到。测试改为两者都到再检查（CPU 满载下 12 次失败 5 次 → 0 次）。这不是 bridge 的问题，记录最终都会到。

## 4. Antigravity

两次运行（`r0-agy-…12-14-18-719Z.json`，`r0-agy-variant-…12-17-28-583Z.json` 加 `--include-default-customizations=false`），结果相同：

**通过的部分**：`initialize` 和 M2 一样（1.5.24，没有 `mcpCapabilities`）；通过 **stdio 转发程序** 挂上 C3Code 的 MCP，工具正确；没有轮次；`session/close` 成功，agy 正常退出，没有留下进程；进程里只有 bridge 的 Node、agy 和转发程序；`/tmp`、`$TMPDIR`、`~/.dsh` 没有变化；工作目录里**没有**新建 `.gemini/skills` 或 `.agents/skills`。

**停止条件 1：关不掉的功能。** 会话一开始 agy 就列出 13 个命令：`goal`、`compact`、`schedule`、`browser`、`plan`、`grill-me`、`teamwork`、`learn`、`boost`、`agy-customizations`、`antigravity-guide`、`run-workflow`、`swarm`。其中 `schedule`（「定时或循环运行指令」）、`swarm`（「多个 agent 并行」）、`browser`（「浏览器 agent 做网页任务」）、`run-workflow` 正是计划要求关闭的。`--include-default-customizations=false` **没有任何作用**。会话的模型选项里还有「Orchestrator」模型。这些是命令列表，模型在一轮里能不能用，要 R1 才知道；但计划规定关不掉就停下来。

**停止条件 2：凭据写进文件。** 第 2 次运行在 `~/.gemini/antigravity-cli/conversations/cc88f49b-7572-4dfa-b318-9b07f40701a4.db` 里找到了这次启动的 C3Code 凭据。原因：agy 没有 HTTP MCP，ACP 只能把 stdio MCP server 的命令、参数和**环境变量**交给它，凭据在环境变量里（M4-SIM-REPORT 第 3.3 条），agy 把整个会话设置存进了自己的对话数据库。
- **这个凭据已经没用了**：它只在 R0 进程里的 C3Code 服务器中有效，R0 结束后服务器已经不在，不会再被接受。
- 第 1 次运行的对话（`5434c624-d16e-4c02-a8c8-388e73c00c57.db`）**很可能也有**，但那次的检查还不搜这些文件，现在凭据已不在内存里，没法再查。
- 按计划，C3Code **不清理** `~/.gemini`。这两个对话是 R0 建的，里面没有你的内容；要不要删由你决定。

**另外：agy 在 `~/.gemini/antigravity-cli/mcp/c3code/` 下写了 5 个工具说明文件**（每个工具一个，第 2 次运行改写了它们，搜过，没有凭据）。这是 agy 对 MCP 工具的缓存，留在你的全局目录里，不会自动删除。按计划，记录为「C3Code 以外的改动」。

其余 agy 自己的写入（计入「自己的日志和会话」，不算失败）：`brain/<会话>`、`conversations/<会话>.db`、`implicit/*.pb`、`cache/onboarding.json`、`conversation_summaries.db`、`jetbox_summaries_proto.pb`。

### 4.1 第 3 次：`--process-per-session`（你选了 B）

`r0-agy-variant-2026-12-05T13-38-18-305Z.json`。12 项通过，1 项没通过：

- **这个模式下 agy 声明了 HTTP MCP**（`mcpCapabilities.http: true`），所以 bridge 用 HTTP 挂上 C3Code，凭据放在请求头里，**不再用转发程序和环境变量**。这次运行新建和改动的 14 个文件（包括 `~/.gemini` 里新的对话数据库）都搜过，**没有凭据**。停止条件 2 在这个模式下解决了。
- **会话开始时没有发命令列表**（前两次一开始就发了 13 个）。这**不能**说明那些功能关掉了：可能只是这个模式下列表晚一点发，比如第一轮时。要知道模型在一轮里能不能用 `schedule`、`swarm`，只有 R1 能看到。停止条件 1 **还没有答案**。
- 会话选项里多了**模式**：`default`（「编辑和命令前询问，按你的权限设置」，当前值）、`accept-edits`（工作区内的编辑不询问）、`plan`。C3Code 保持 `default`。这对审批是好消息，R1 要实测。
- 进程：bridge 的 Node 和两个 agy 进程（前端和每个会话的 worker），停止后都退出了。工作目录里没有新文件。
- 没通过的一项：`~/.gemini/antigravity-cli/mcp/c3code/` 的 5 个工具说明文件又被改写（和前两次一样，没有凭据）。

## 5. 需要你决定

计划第 6 节：没有通过时，由你决定，例如只保留其中一个，或者退回 v0.5。可选：

- **A. M4 只保留 dsh，agy 退回 v0.5**：继续 dsh 的 R1（付费，每次 ≤ $0.15，需要你同意），决定 4 和 R2 改成只用 dsh 的组合。agy 等它有按会话关闭功能、或 HTTP MCP 的办法再说。
- **B. 已做（4.1）**：凭据问题解决了；命令能不能关，R0 看不出来。
- **B2. agy 用 `--process-per-session` 继续做 R1**：用你的 Google 额度（不花钱），看一轮里模型实际能用哪些工具；如果用了 `schedule`、`swarm`、子 agent 或网页，团队会立即停止（bridge 的规则），然后 agy 退回 v0.5。`~/.gemini/antigravity-cli/mcp/c3code/` 的缓存文件每次都会改写，要你接受。
- **C. 整个 M4 停下**，重新讨论。

建议：**dsh 照计划继续 R1**（付费，每次问你），**agy 用 B2**，等 R1 再定它的去留（决定 4 本来就在 R1 之后）。
