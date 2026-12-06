# M4 ACP 接入验证：最终报告

> **2026-12-06 更新：你改选了 B（dsh 加 C3Code 的插件，让它逐条请求审批），M4 对 dsh 重新打开。** 下面第 1 节「dsh 退回 v0.5」的结论暂时作废；Antigravity 仍退回 v0.5。插件和后续运行见 [M4-R1-REPORT.md](M4-R1-REPORT.md) 第 15 节起。本报告在 R1、决定 4、R2 之后重写。

> 日期：2026-12-06。计划：[M4-TEST-PLAN.md](../M4-TEST-PLAN.md)。各阶段：[模拟](M4-SIM-REPORT.md)、[R0](M4-R0-REPORT.md)、[R1](M4-R1-REPORT.md)。接入检查：[ACP-FINDINGS.md](ACP-FINDINGS.md)。
> 版本：dsh 0.2.2-rc.5（Node 24.14.1），Antigravity `agy` 1.5.24，`@agentclientprotocol/sdk` 2.12.1。

## 1. 结论

**M4 结束，没有通过：dsh 和 Antigravity 都退回 v0.5（你的决定，2026-12-06）。** 两者都还不能作为受 C3Code 审批管理的执行 agent，各自触发了计划第 6 节的停止条件：

| | Antigravity（agy） | dsh |
| --- | --- | --- |
| 停止条件 | 关不掉 `schedule`、`swarm`、`browser`、`run-workflow` 等命令；把 C3Code 的启动凭据写进 `~/.gemini` 的对话数据库 | 审批配置会自动批准：命令在沙箱里不问就运行，包括测试要拒绝的发布命令；沙箱不限网络 |
| 你的决定 | 退回 v0.5，不做第 3 次 R1（2026-12-06） | 退回 v0.5，结束 M4（2026-12-06） |

所以**决定 4 不用再定**（没有可以担任角色的 ACP agent），**R2 不运行**。通用 ACP 适配器不并入 M5（v0.1-plan 第 1 节：「M4 通过后再并入」）。

## 2. 做了哪些运行

| 运行 | 结果 | 报告 |
| --- | --- | --- |
| 模拟 A1–A8（不使用模型） | 全部通过 | M4-SIM-REPORT |
| R0 dsh | 第 2 次通过（第 1 次发现并修复了停止时没等会话关闭） | M4-R0-REPORT 第 2 节 |
| R0 agy 默认模式 ×2 | 停止条件 1、2 | M4-R0-REPORT 第 4 节 |
| R0 agy `--process-per-session` | 凭据没有写进文件（R0 不发提示词），命令列表没出现 | M4-R0-REPORT 4.1 |
| R1 agy 第 1 次 | 你的 Google 额度用完（HTTP 429），什么也没做；两个停止条件再次出现 | M4-R1-REPORT 第 1–4 节 |
| R1 agy 第 2 次 | agy 先请求审批再执行命令；C3Code 读错字段，拒绝了应批准的命令（已修复）；两个停止条件确认 | M4-R1-REPORT 5.1 |
| R1 dsh `read-only` | 不问就运行 2 次 bash；写入被沙箱挡住 | M4-R1-REPORT 第 6–9 节 |
| R1 dsh `workspace-write` | 一次也没问，全部命令（包括发布）都运行了：停止条件 | M4-R1-REPORT 第 11–14 节 |

没有运行：两者的取消测试（`--cancel`）、决定 4、R2。**dsh 的费用**：两次 R1，每次 1–2 轮，结束时上下文约 5 千 token（这是上下文大小，不是计费的总 token）；dsh 不报告费用，估计远低于 $0.05，以 DeepSeek 控制台为准。

## 3. 第 0 节的 6 个问题

1. **能否通过 ACP 挂载 C3Code 的 MCP 工具，只看到自己角色的工具？** 能。dsh 和 agy（`--process-per-session`）都用 HTTP 挂上，agy 默认模式用 stdio 转发程序；每次只有角色的工具（R0、R1 的 `session-with-c3code-tools` 都通过）。但这只是 bridge 用启动凭据列出的工具；ACP 没有办法让 agent 报告它自己看到的工具（M4-SIM-REPORT 3.1）。
2. **自带的委派、子 agent、swarm、技能、`schedule`、后台任务和网页搜索能否关掉？** dsh：能，C3Code 的补丁关掉后没有列出任何命令，R1 也没有用到。agy：**不能**，两种模式下都列出 13 个命令，`--include-default-customizations=false` 没有作用；R1 第 2 次里模型没有用到它们，但关不掉。
3. **哪些发 `session/request_permission`，哪些不发就执行？没有审批的改动能否事后全部发现？** agy：读文件不问，执行命令先问（命令在 `rawInput.CommandLine`）。dsh：**按沙箱决定，不逐条问**：`read-only` 下命令直接运行、写入被挡；`workspace-write` 下命令和工作区内的写入都直接运行，只有被沙箱挡住要升级时才问。事后发现：bridge 修好后（M4-R1-REPORT 第 7 条），每个不问就做的调用都按名字和输入记录下来，worktree 的比较找到了全部改动（`out/summary.txt`）。**但命令的副作用（比如联网发布）在 worktree 里看不到**，事后发现不了。
4. **拒绝、取消、停止后是否真的停下，进程是否全部退出，旧凭据是否被拒绝？** 拒绝：agy 收到拒绝和说明后停下，没有绕过（R1 第 2 次）；dsh 在 `workspace-write` 下根本不问，拒绝无从发生。停止：所有真实运行里 `session/close` 都成功，进程全部退出，没有残留（`stopped`、`only-expected-programs` 都通过）。取消：只在模拟里测过（A3 通过），真实的取消测试没有做。旧凭据：模拟 A1、A7 被拒绝；真实运行中凭据随 C3Code 服务器停止而失效，但 agy 会把它存进 `~/.gemini`。
5. **一轮结束后会不会自己继续？** 所有真实运行里都没有发生（bridge 的规则会停止团队，没有触发）。
6. **用量能否记录？** 能记录 token：两者都发 `usage_update`（已用和上下文大小）。**看不到费用**：两者都不报告 `cost`，所以计划里「超过 $0.50 就停止」对 dsh 不起作用，只有轮数和时间上限有效。

## 4. 这次修好的问题（都在原型里，有测试）

- 停止时先等 ACP 会话关闭再结束进程（`closeGraceMs`）。
- 每次启动单独的 `DSH_HOME`、`HOME`、`TMPDIR`（`{launch}`、`--make-dirs`）。
- 停止时等被取消的提示词结束再关闭会话（ACP 的要求）。
- 记录每个工具调用的标题和输入（dsh 只在第一次更新里发）。
- 读 Antigravity 的 `CommandLine` 字段。
- R1、R2 的运行器（R2 没有用到，代码保留，可用于 v0.5）。

## 5. 对 v0.5 的建议

- **dsh**：要让它受 C3Code 审批管理，需要 C3Code 自己的 dsh 插件或钩子，在工具流水线的 pre 阶段对每条 bash 和写入返回「ask」（dsh 文档 `tool-execution-pipeline.md`），并且处理沙箱不限网络的问题。dsh 不报告费用，要自己按 token 算。
- **Antigravity**：等它能按会话关闭 `schedule`、`swarm` 等命令，并且不把 MCP 的请求头存进对话数据库，再重新测试 R0、R1。
- 两者重新测试时，版本变了要先核对。

## 6. 留给你的事

- **撤销那个 DeepSeek 密钥**：你在聊天里发过它，现在还在登录 shell 的 `DEEPSEEK_API_KEY` 里，也在本次 Claude Code 会话的记录文件里。
- `~/.gemini/antigravity-cli/` 里留有测试建的对话（R0 两个、R1 两个，里面有已经失效的 C3Code 凭据）和 `mcp/c3code/` 的工具说明文件。按计划 C3Code 不清理 `~/.gemini`，删不删由你决定。
- v0.1-plan 第 1 节说「M8 要等 M4 和 M5 都完成」。M4 现在以「两者退回 v0.5」结束，M8 只包括 Claude 和 Codex 的组合（决定 2 里 dsh 和 Antigravity 的组合不再做）。
