# M4 R1 报告：Antigravity（agy）

运行：`r0-runs/r1-agy-2026-12-05T14-31-27-220Z.json`（`--process-per-session`，答复自动）。**没有通过。** 计划第 6 节的两个停止条件都出现了，所以 agy 的 R1 停在这里，取消测试（`--cancel`）没有做。dsh 的 R1 还没有运行（要付费，等你同意）。

## 1. 这一轮什么也没做：你的 Google 额度用完了

agy 自己的日志：第一轮发给模型时返回 HTTP 429「Individual quota reached … Resets in 1h39m」（06:16 时）。所以 agy 没有提出请求、没有提交结果，团队等到 15 分钟上限后停止。审批、拒绝和备注、范围这些检查都**没有测到**（`flow-completed`、`asked-for-each-action`、`approved-ran`、`denial-and-note`、`scope`、`turns-ok` 没通过，都是这个原因）。

## 2. 停止条件 1：关不掉的功能（R0 第 3 次的疑问有了答案）

会话开始、第一轮发出后，agy 发来了和默认模式一样的 13 个命令，包括 `schedule`、`swarm`、`browser`、`run-workflow`、`teamwork`、`boost`。**`--process-per-session` 也关不掉它们。** 模型选项里还有「Orchestrator」模型。因为模型没有运行，它会不会真的用这些功能，这次看不到（工具调用：无）。

## 3. 停止条件 2：凭据又写进了文件

`~/.gemini/antigravity-cli/conversations/f6812b28-9733-439a-a772-7fe9fd8dc6c6.db` 里有这次启动的 C3Code 凭据。R0 第 3 次没有找到，是因为 R0 不发轮次；一旦发出第一轮，agy 就把会话设置（包括 HTTP MCP 的请求头，凭据在里面）存进自己的对话数据库。**所以 `--process-per-session` 并没有解决这个问题。**
- 这个凭据**已经没用了**：它只在这次运行的 C3Code 服务器中有效，服务器已经停止。
- 按计划 C3Code 不清理 `~/.gemini`；这个对话是测试建的，没有你的内容，删不删由你决定。

## 4. 其他

- 通过：版本、就绪、只有 C3Code 的两个工作者工具（HTTP）、没有被禁止的工具调用、`session/close` 成功并正常退出、进程里没有泄露、只运行了 node 和 agy、bridge 没有错误。
- `~/.gemini/antigravity-cli/mcp/c3code/` 的工具说明文件又被改写（换成了这次的 `ask_lead`、`submit_result`），没有凭据，和 R0 一样。
- `outside-unchanged` 没通过：`$TMPDIR` 里有别的程序（`identityservicesd`、OneDrive、`IMTransferAgent`、`mat-debug-22635.log`）在这 15 分钟里的写入，不是 C3Code 或 agy 的。15 分钟的等待让这个比较更容易受干扰。

## 5. 需要你决定

agy 在两种模式下都有关不掉的 `schedule`、`swarm` 等功能，并且会把 C3Code 的凭据存进 `~/.gemini`。按计划第 6 节，建议：

- **A（建议）：M4 只保留 dsh，agy 退回 v0.5。** 继续 dsh 的 R1（付费，每次 ≤ $0.15，每次问你）；决定 4 的组合改为只用 dsh（例如 Claude 负责人 + dsh 工作者 + Codex 审查者，和 Codex 负责人 + dsh 工作者 + Claude 审查者）。
- B：等额度恢复（约 08:00 后）再跑一次 agy R1，只为看模型会不会用这些功能。停止条件仍然存在，结果改变不了 A 的结论。
- C：整个 M4 停下，重新讨论。
