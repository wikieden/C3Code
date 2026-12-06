# M4 ACP 接入验证：模拟阶段报告

> 日期：2026-12-05。计划：[M4-TEST-PLAN.md](../M4-TEST-PLAN.md) 第 3 节。接入检查：[ACP-FINDINGS.md](ACP-FINDINGS.md)。
> **没有使用模型，也没有运行 dsh 或 agy。** 用的是官方 SDK 写的模拟 ACP agent（`test/fixtures/fake-acp.ts`），它**不是** dsh 或 Antigravity。

## 1. 结果

`pnpm check` 通过：23 个测试文件，329 个测试（M1、M3 的 320 个加上 M4 的 9 个），1 个跳过（和以前一样）。

| 标准 | 测试（`test/m4.test.ts`） | 结果 |
| --- | --- | --- |
| A1 连接 | `initialize` 不声明客户端文件系统和终端；`session/new` 带 HTTP MCP，`cwd` 是 worktree 的真实路径；停止后 `session/close`，agent 退出 | 通过 |
| A2 审批 | 请求带命令和工具种类；批准后执行一次，只选 `allow_once`（不选 `allow_always`）；拒绝时选 `reject_once`，说明在下一轮作为消息送达 | 通过 |
| A3 取消和停止 | 等待中停止团队：请求作废，agent 收到 `cancelled`，发送 `session/cancel`，关闭会话，命令没有执行 | 通过 |
| A4 没有审批的改动 | agent 不发请求就改文件：记录为 unapproved（`edit`），团队不停（cooperative），文件在 worktree 里可以找到 | 通过 |
| A5 自己继续 | 一轮结束后又发输出：团队停止（`unexpected-turn`） | 通过 |
| A6 不支持的方法 | agent 发扩展请求：立即得到 `-32601`，继续工作 | 通过 |
| A7 stdio 转发 | agent 不声明 HTTP MCP：通过 `agents/mcp-stdio-forward.ts` 看到 `ask_lead`、`submit_result` 并提交；凭据不在参数里 | 通过 |
| A8 禁止的工具 | 子 agent 更新、网页 fetch：团队停止（`forbidden-action`） | 通过（2 个） |

## 2. 做了什么

- `agents/acp-bridge.ts`：用 `@agentclientprotocol/sdk` 2.12.1 的客户端，规则见文件开头。
- `src/acpAdapter.ts`：把 bridge 的几种消息转成 C3Code 的信号。
- `agents/mcp-stdio-forward.ts`：stdio 转 HTTP 的 MCP 转发程序，只转发工具列表和调用。
- `dsh`、`agy` 加入 provider；重启时不恢复会话；拒绝说明放在下一轮（ACP 的回答没有说明字段）。

## 3. 发现和限制

1. **「服务器看到这次启动连接」的检查由 bridge 完成**：C3Code 在 agent 列出工具时才记录连接，而 ACP 没有办法让 agent 报告它看到的工具。现在 bridge 在 `session/new` 之后用这次启动的凭据自己列一次工具，再报告 ready。**这不能证明 agent 自己连上了**；dsh 文档说 MCP 连不上时 `session/new` 会失败（ACP-FINDINGS 2.2），agy 要在 R0 看。
2. **SDK 会丢掉格式不对的消息**：模拟 agent 发的 `subagent_update` 少了必填的 `sessionId` 时，SDK 的格式检查把它丢了，bridge 根本看不到。真实 agent 如果发了 SDK 不认识的更新，C3Code 也不会知道。R0 要看 bridge 报告里的消息计数，和 agent 实际发的对比。
3. **stdio 转发程序的凭据在环境变量里**：ACP 只能给 stdio MCP server 命令、参数和环境变量。凭据放在环境里（不在参数里），转发程序启动后就从自己的环境里删掉。同一用户的其他程序在这之前可能读到；停止后凭据失效。
4. **指令放在第一条提示词前面**：ACP 没有标准的系统提示字段（agy 有 `_meta` 扩展，按规则不按名字分支，暂不使用）。
5. 没做的：真实 agent 的进程树检查（R0 做）；用 dsh/agy 的 `session/resume`（重启时都开新会话，和 Claude、Codex 一样）。

## 4. 下一步

R0（不发提示词、不用 key）需要先写真实测试的运行程序（像 `r0/main.ts`），并且**每次运行前问你**。
