# Codex 0.172.0 接口文件核对

> 2026-12-01。用本机的 codex-cli 0.172.0 运行 `codex app-server generate-json-schema`，生成普通接口和实验接口（`--experimental`）两份文件，放在 [codex-schema-0.172.0](codex-schema-0.172.0)。**没有启动 app-server 或 agent，没有登录，也没有使用模型。**
>
> 生成时使用空的临时 `HOME` 和 `CODEX_HOME`，清空了环境变量，并用 macOS 沙盒禁止联网。临时 `CODEX_HOME` 里没有写入任何文件。程序的 SHA-256 记录在 `codex-schema-0.172.0/codex-binary.sha256`。
>
> **接口文件只说明消息的格式，不说明 Codex 实际怎样运行。** 下面标为「推断」的内容，要在 R0 和 R1 中确认。

## 1. 结论

| 计划里的说法 | 核对结果 |
| --- | --- |
| `turn/start` 返回 Codex 自己的 turn ID | **符合**。返回 `turn.id`，说明是 UUIDv7 |
| 只有 `turn/completed` 的 `completed` 才算成功 | **符合，但要补充**：状态还有 `inProgress`。在 `turn/completed` 里收到它，要当作未知状态，停止团队 |
| `turn/steer` 要提供当前的 turn ID | **符合**：`expectedTurnId` 必填，不一致时请求失败 |
| `turn/interrupt` 只停止当前一轮，清理后台命令需要 `experimentalApi` | **符合**：`thread/backgroundTerminals/clean` 只在实验接口里 |
| 在 `thread/start` 的 `config` 里设置 MCP | **接口文件不能确认**：`config` 可以是任意对象，没有规定能写哪些设置。`agents.enabled`、`features.*`、`shell_environment_policy`、`mcp_servers` 也一样 |
| 用权限配置限制可读文件 | **只能用实验接口**：`permissions` 字段只在实验接口里，而且只是一个配置名称，不能和 `sandbox` 同时使用。普通接口的只读沙箱只能控制写入和联网，**不能限制读取** |
| 检查 agent 能看到的工具 | **只能列出 MCP 工具**：`mcpServerStatus/list` 会返回每个 MCP server 的工具和错误，但没有接口能列出 Codex 自带的工具 |

## 2. 对计划的影响

1. **是否使用实验接口：用户已决定首次真实测试只用普通接口（2026-12-01）。** 计划要求限制 Codex 能读取的文件，这只能通过实验接口做到。打开 `experimentalApi` 后，Codex 还可能发送更多的消息和字段，C3Code 的严格检查可能因此停止团队。两种做法：
   - **只用普通接口（已采用）**：使用只读沙箱、关闭命令工具、使用空的工作目录。一轮里只要出现读写文件、运行命令、网页搜索或子 agent 的内容，就停止团队。**这样不能阻止读取，只能在发生后停止**；文件内容可能已经发送给 OpenAI。
   - **使用实验接口**：在 `config` 里定义权限配置，再用 `permissions` 选择它。还要确认实验接口带来的新消息不会让测试失败。
2. **准备检查（E4）要改成两部分**：用 `mcpServer/startupStatus/updated` 等待 C3Code 的 MCP 变成 `ready`，再用 `mcpServerStatus/list` 核对工具列表。Codex 自带的工具只能通过 `config/read` 的实际设置**间接确认**，还要在一轮里检查出现的内容类型。
3. **一轮里可能出现 19 种内容。** 首次测试只允许 `userMessage`、`agentMessage`、`reasoning` 和调用 C3Code 的 `mcpToolCall`；`plan` 和 `contextCompaction` 是否允许，在 R0 前决定。出现其他类型，包括 `commandExecution`、`fileChange`、`webSearch`、`collabAgentToolCall`、`subAgentActivity`、`dynamicToolCall`、`imageView` 和 `sleep`，就停止团队。
4. **`sleep` 可能让 agent 在一轮里等待**，而不是结束这一轮，这违反「不查询状态」的要求。R0 要确认它是否可用；出现就算不通过。
5. **可以核对实际生效的设置**：`thread/start` 会返回实际使用的审批方式、审批对象、沙箱、模型和加载的说明文件（`instructionSources`）。R0 要求审批对象是 `user`，说明文件列表为空。

## 3. Codex 可能发来的 10 种请求

审批一律拒绝（E6）。拒绝方式如下；**JSON-RPC 错误回复是否被 Codex 正确处理，接口文件不能证明**，要在 R0 前用模拟消息测试 C3Code 这一侧。

| 请求 | 拒绝方式 |
| --- | --- |
| `item/commandExecution/requestApproval` | `decision: "decline"` |
| `item/fileChange/requestApproval` | `decision: "decline"` |
| `item/permissions/requestApproval` | 不授予任何权限：`permissions: {}`，`scope: "turn"`。没有专门的拒绝选项 |
| `mcpServer/elicitation/request` | `action: "decline"` |
| `item/tool/requestUserInput` | 没有拒绝选项，返回 JSON-RPC 错误，并停止团队 |
| `item/tool/call`（动态工具） | 不应出现，因为 C3Code 不设置动态工具（实验接口）。出现就返回 `success: false`，并停止团队 |
| `account/chatgptAuthTokens/refresh` | 不应出现，因为测试使用 API key。出现就返回 JSON-RPC 错误，并停止团队 |
| `attestation/generate` | 只有设置 `requestAttestation` 才会出现，C3Code 不设置。出现就返回 JSON-RPC 错误，并停止团队 |
| `applyPatchApproval`、`execCommandApproval`（旧接口） | `decision: "denied"` |

`cancel` 和 `abort` 会结束当前一轮，不用于普通的拒绝。

## 4. 其他发现

- **可以对应 C3Code 发出的消息**：`turn/start` 和 `turn/steer` 都可以设置 `clientUserMessageId`，`userMessage` 里有 `clientId`。它们可能是同一个值（推断），R1 要确认。
- **会话文件的位置**：thread 信息里有 `path`，E8 可以据此检查会话文件里有没有凭据。`ephemeral` 可以不保存会话，但 R3 要测试恢复，所以 R3 不能使用它。
- **可以关闭 Codex 的统计**：设置里有 `analytics.enabled`。它能关闭哪些数据收集，接口文件没有说明。
- **审批对象**：`approvalsReviewer` 可以是 `user`、`auto_review` 或 `guardian_subagent`。后两种会让其他 agent 处理审批，测试必须使用 `user`。

## 5. 没有确认

- `config` 里的 MCP 地址、`http_headers`、`agents.enabled`、`features.multi_agent`、`features.shell_tool` 和 `shell_environment_policy` 是否有效。接口文件不检查这些设置，要在 R0 用 `config/read` 和实际的一轮确认。
- 关闭命令工具后，Codex 还剩哪些自带工具。
- Codex 会使用哪个 MCP 协议版本。

## 6. 重新生成

```bash
C=~/.codex/packages/standalone/releases/0.172.0-aarch64-apple-darwin/bin/codex
T=$(mktemp -d); mkdir -p "$T/home/codex-home"
env -i HOME="$T/home" CODEX_HOME="$T/home/codex-home" PATH=/usr/bin:/bin TMPDIR="$T/home" sandbox-exec -p '(version 1)(allow default)(deny network*)' "$C" app-server generate-json-schema --out "$T/stable"
env -i HOME="$T/home" CODEX_HOME="$T/home/codex-home" PATH=/usr/bin:/bin TMPDIR="$T/home" sandbox-exec -p '(version 1)(allow default)(deny network*)' "$C" app-server generate-json-schema --experimental --out "$T/experimental"
```

## 7. Codex 0.173.0（2026-12-01 补充）

第三次 R0 运行后，本机的 Codex 在 22:05 自动更新到 0.173.0，第四次运行因此在启动前停下。用第 6 节的方法（版本号改为 0.173.0）重新生成了接口文件，放在 [codex-schema-0.173.0](codex-schema-0.173.0)。临时 `CODEX_HOME` 里同样没有写入文件。

和 0.172.0 比较：

- **Codex 发给 C3Code 的消息没有变**：`ServerNotification.json` 和 `ServerRequest.json` 两份完全相同，拒绝请求的方式和处理通知的规则不用改。
- `config/read` 的返回少了 `tools.client_search_provider`，C3Code 不读这一项。
- 新增 `StartupGatewayOAuthChangedNotification`，只出现在 `--startup-oauth` 连接上，不在普通的通知列表里。C3Code 不使用这种连接；如果收到，按未知消息处理，停止团队。
- 其他改动在 C3Code 不发的请求里：`account/login` 的网关参数、`fs/getMetadata` 的文件大小、hook 的 `onFailure`。实验接口另外改了 `turn/start`、`turn/steer` 和 guardian 审批的参数，R1 实现对话前要再核对。

结论：R0 的版本检查改为 0.173.0。**Codex 会自己更新**，每次真实运行前都要先看版本，变了就按这一节的方法重新核对。

## 8. Codex 0.174.0（2026-12-04 补充，M3 开始前）

本机的 Codex 已经自己更新到 0.174.0（程序 SHA-256 记录在 `codex-schema-0.174.0/codex-binary.sha256`）。用第 6 节的方法重新生成了普通接口和实验接口两份文件，放在 [codex-schema-0.174.0](codex-schema-0.174.0)（不进 git）。临时 `CODEX_HOME` 里没有写入文件；Codex 提示不能在临时文件夹里创建辅助程序，不影响生成。**没有启动 app-server 或 agent，没有登录，也没有使用模型。**

0.173.0 的程序已经不在本机。第 7 节记录了 0.173.0 的 `ServerRequest.json` 和 `ServerNotification.json` 和 0.172.0 完全相同，所以这次和本机仍有的 0.172.0 比较（同样的方法重新生成）：

- **请求的种类没有变**：仍是第 3 节的 10 种，审批请求的参数和回答都没有变。拒绝方式和 M3 计划第 2.2 节的审批做法都不用改。
- **通知的种类没有变**（87 种），只多了可选字段：`agentMessage` 的审核结果多了 `promptWellbeingResults`（新类型 `PromptWellbeingResult`）；`mcpServer/startupStatus/updated` 多了 `durationMs`；`imageGeneration` 项多了 `imageMetadata`。C3Code 不读这些字段；**解码时多出的字段要允许**，M3 写代码时用模拟消息确认。
- 动态工具调用（`item/tool/call`）多了 `supportedResultFormat`。C3Code 不设置动态工具，出现时仍停止团队。
- 其他改动在 C3Code 不发的请求和返回里（`config/read`、`thread/*` 的返回、`fs/getMetadata`、hooks 等），和第 7 节一样包括 `StartupGatewayOAuthChangedNotification`。

结论：**M3 使用 Codex 0.174.0**（你在 2026-12-04 同意）。R0 的版本检查和测试里的接口文件路径（`r0/clis.ts`、`test/r0.test.ts`、`src/realAdapters.ts` 的注释）在 M3 写代码时改为 0.174.0。

> **2026-12-04 补充**：接口文件只能说明消息的格式，**看不出 Codex 拒绝哪些设置**。0.174.0 的接口仍然列出 `untrusted`，但启动设置 `approval_policy = "untrusted"` 会被拒绝（Codex T0 因此失败，见 M3-SIM-REPORT.md 第 7.5 节）。现在 `--check-only` 会用 worker 的设置真正启动一次 Codex（不登录、不开始一轮、网络被挡住）来发现这类问题。
