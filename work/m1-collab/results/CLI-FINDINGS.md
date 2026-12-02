# Claude 和 Codex 的接入检查

> 2026-12-01。只阅读了官方文档和 T3 源码（`c959fac`），并运行了本机工具的版本和帮助命令。**没有启动 agent、登录、查看登录文件、使用额度，也没有安装或更新任何内容。**
>
> **[官方]** 来自官方文档；**[T3]** 来自 T3 源码；**[本机]** 来自版本或帮助命令；**[推断]** 还没有测试。文档随时会变，真实测试和发布前都要重新核对。

## 1. 结论

1. **技术上可以进入真实测试**，但要先补上第 4 节里 M1 缺少的功能。文档说明了怎样使用 MCP、开始和结束一轮、中断和恢复。两家的实际表现仍然没有测试。
2. **登录规则会影响产品怎么发布，要先解决。** 不能因为 T3 这样做，或者技术上可行，就认为 C3Code 可以使用用户的 Claude 或 ChatGPT 订阅。见第 2 节。
3. **建议真实测试只用单独的 API key**，不使用已登录的账号。这样和两家对开发者的建议一致，也更容易限制费用。
4. **第一次真实测试只测协作**：不让 agent 读写文件或运行命令。这不能证明它们能完成编程任务，要之后再测。

## 2. 登录和使用规则（不是法律意见）

### 2.1 Claude

| 来源 | 官方说法 |
| --- | --- |
| [Agent SDK 说明](https://code.claude.com/docs/en/agent-sdk/overview) | 没有事先批准时，第三方开发者不能在产品里提供 Claude.ai 登录或订阅额度，包括用 Agent SDK 开发的 agent。应使用 API key |
| [法律和合规](https://code.claude.com/docs/en/legal-and-compliance) | 开发者应使用 API key 或支持的云平台，不能代表用户使用订阅凭据，也不能收集、保存或转交 Claude.ai 凭据 |
| 同上，「在产品中提供 Claude Code」 | 除非另有约定，在产品里预装或运行 Claude Code 要同意商业条款。程序不能修改，**不能去掉或限制任何登录方式**。每位用户使用并支付自己的账号。这些规则不禁止用户自己用订阅登录**未修改的** Claude Code |
| [登录说明](https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account) | 第三方工具优先使用 API key 或 linked billing。Anthropic 可以自行决定是否允许付费用户通过部分第三方工具使用，并可能从 usage credits 扣费。**禁止把第三方工具的用量算到订阅额度里** |
| [在 Claude 订阅中使用 Agent SDK](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) | 登录订阅后，Agent SDK、`claude -p` 和第三方应用目前仍使用订阅额度（2026-06-15 的说明；2026-10-07 的更新只重新确认了 Agent SDK 和 `claude -p`） |
| [Linked billing](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app) | 测试版。用户把自己的 Console 组织关联到应用并直接付费，不用提供 API key。**不能关联订阅，应用在自己的组织里运行 Claude** |

**还不清楚的两点**

1. **C3Code 能不能通过 Agent SDK，控制用户自己安装并登录的 Claude Code？** 「从订阅额度扣除」说的是计费方式，不等于允许所有第三方产品这样做。
2. **只支持 API key 会不会违反规则？** Agent SDK 的说明要求使用 API key，但在产品里运行 Claude Code 时，又不能限制它自带的登录方式。不清楚哪条规则适用于 C3Code 的做法。

**发布前要向 Anthropic 书面确认这两点**，包括 Agent SDK 加用户已安装程序的做法、订阅登录和只支持 API key。确认前，不把订阅登录写成 C3Code 的功能。

### 2.2 Codex

| 来源 | 官方说法 |
| --- | --- |
| [App Server](https://learn.chatgpt.com/docs/app-server) | 用来把 Codex 加入自己的产品。已经使用 app-server 登录的本地或开源应用可以继续使用，但建议改用 Sign in with ChatGPT。**商业或托管服务从来不允许使用 app-server 登录** |
| [开源和本地应用](https://developers.openai.com/siwc/token-sharing-open-source) | 开源和本地运行的应用可以通过 Sign in with ChatGPT，请用户同意使用 ChatGPT 订阅。收费或远程托管的应用要先填写申请表 |
| [配合 app-server](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) | C3Code 要自己完成登录、保存和更新凭据，再通过环境变量传给 app-server。更新凭据后要重启 app-server，再恢复对话 |
| [预览版限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) | 不支持托管的 MCP 和 `tool_search` 等功能。支持本地的 MCP 工具 |

API key 登录是 [官方支持的方式](https://learn.chatgpt.com/docs/auth)。C3Code 如果免费、开源并在本地运行，**看起来**符合 Sign in with ChatGPT 的适用范围。如果收费或远程托管，要先申请。**发布前要按最终的许可证和收费方式再确认。**

## 3. 技术检查

### 3.1 版本

| | Claude | Codex |
| --- | --- | --- |
| 本机版本 [本机] | Claude Code 2.1.333 | codex-cli 0.172.0 |
| 接入方式 | Agent SDK，使用已安装的程序 | `codex app-server`，通过 stdio 连接 |
| 稳定性 | 使用公开的 SDK | 官方文档把它用于产品集成；**0.172.0 的帮助仍标为 experimental** [本机]。普通接口和需要 `experimentalApi` 的接口是分开的 [官方] |
| 要安装的 npm 包 | Agent SDK、`zod`、`@anthropic-ai/sdk` 和 `@modelcontextprotocol/sdk` [官方 npm] | 不需要，直接使用 stdio 上的 JSON-RPC |

- **原来的计划少列了两个包**：Agent SDK 0.3.330 和 0.3.333 都要求 `zod ^4`、`@anthropic-ai/sdk >=0.93.0` 和 `@modelcontextprotocol/sdk ^1.29.0`。两个版本都没有声明安装脚本。
- **对应的 SDK 版本是 0.3.333**：它对应 Claude Code 2.1.333，0.3.330 对应 2.1.330。0.3.333 发布于 2026-11-30 19:07:51 UTC，按 24 小时规则，满 24 小时后**已安装（2026-12-01）**，见 [真实测试计划](../REAL-TEST-PLAN.md) 2.1.1。
- **直接运行 Codex 程序**：本机的 `codex` 是一个 shell 函数，有时会修改模型设置 [本机]。测试要使用程序的完整路径。

### 3.2 怎样对应 C3Code 的规则

| C3Code 的要求 | Claude | Codex | 还要测试 |
| --- | --- | --- | --- |
| 每个 agent 使用单独的进程 | `query()` 会启动一个进程；`spawnClaudeCodeProcess` 可以设置进程组和标记 [官方] | 每个 agent 启动一个 app-server。T3 会让多个 thread 共用一个 [T3]，C3Code 不这样做 | 真实的子进程、进程组和退出过程 |
| 只有上一轮结束后，才发送下一条 | 每次回复结束都有 `result`。发送时设置 `uuid`，再用 `user_message_uuids` 对应结果 [官方] | `turn/start` 会返回 Codex 自己的 turn ID。只有 `turn/completed` 里的状态是 `completed` 才算成功；`failed` 和 `interrupted` 都不算 [官方] | 每一轮能否正确对应；开始的确认是否可靠 |
| 排队的消息由 C3Code 保存 | 一轮进行中发送的消息，默认会加入这一轮。中断后，**已经发送但还没有处理的消息仍可能继续执行** [官方]。所以 C3Code 一次只发送一条 | `turn/steer` 会加入正在进行的一轮，而且要提供当前的 turn ID [官方]。普通排队不用它 | 停止后没有遗留消息 |
| 「立即发送」 | `priority` 为 `next` 时，会在正在运行的工具调用完成后加入当前一轮。`now` 可能中断当前一轮 [官方] | `turn/steer` [官方] | 两种行为不完全相同，界面要分别说明 |
| 使用 C3Code 的 MCP | `setMcpServers()` 通过 stdin 传递，会返回是否连接成功 [官方、T3] | 在 `thread/start` 的 `config` 里设置，通过 stdio 传递 [T3] | 第一轮开始前，工具是否都已经可用；MCP 协议版本是否兼容 |
| 凭据不出现在命令行 | **不要使用 `mcpServers` 选项。** T3 说它会让凭据出现在命令行里；改用 `setMcpServers()` [T3] | 不把凭据放在 `-c` 参数里。T3 在 thread 配置里使用 `http_headers` [T3]。也支持环境变量 [官方]，但命令可能也能读到 | 检查命令行、环境变量、日志和会话文件 |
| 只使用指定的 MCP | `strictMcpConfig: true`、`settingSources: []` [官方]。组织管理的设置仍可能生效 | 使用临时的 `CODEX_HOME` [推断] | 个人设置和其他 MCP 是否真的没有加载 |
| 关闭自带的子 agent | 首次测试用 `tools: []` 关闭全部内置工具；正式版要去掉 `Agent` 和其他能启动任务的工具 [官方] | `agents.enabled = false`，`features.multi_agent = false` [官方] | 模型能看到哪些工具，以及能否绕过 |
| 主 agent 不能改代码 | 不提供编辑和命令工具。以后只提供读取工具 [官方] | `features.shell_tool = false` 可以关闭命令工具，但**不能证明所有编辑工具都已关闭** [官方、推断]。还要使用只读权限 | 所有可用工具，以及能否修改文件 |
| 权限审批 | `canUseTool` 只处理需要询问的操作。某些操作不会询问，例如启动子 agent [官方] | app-server 会发送审批请求。只把 C3Code 的 MCP 设置为 `approve` [官方] | 第一次测试拒绝其他所有请求 |
| 停止 | `close()` 会结束进程。`interrupt()` 会保留会话，也可能让排队的消息继续执行，**所以不能用来停止团队** [官方] | `turn/interrupt` 只停止当前一轮，后台命令要另外清理。清理接口需要 `experimentalApi` [官方] | 停止时要结束并检查整个进程树，不能只中断当前一轮 |
| 重启后继续 | `resume` 使用会话 ID [官方] | `thread/resume` 使用 thread ID [官方] | C3Code 必须等用户同意后再继续，并设置新的 MCP 凭据 |

### 3.3 安全限制

- **Codex 的沙箱管不到 MCP** [[官方](https://learn.chatgpt.com/docs/permissions)]。C3Code 必须继续自己检查凭据和角色，不能依赖沙箱。
- **只读不等于不能读取私人文件。** Codex 可以用权限配置限制读取范围，但不能和旧的沙箱设置混用 [官方]。第一次测试关闭命令工具，同时限制读取范围。
- **Codex 运行的命令可能读到 API key。** Codex 默认不会过滤名称里有 `KEY`、`SECRET` 或 `TOKEN` 的环境变量 [官方]。第一次测试要关闭命令工具，还要设置 `shell_environment_policy.inherit = "none"`。
- **Claude 的官方安全文档建议**把 API key 放在 agent 接触不到的地方，例如由代理添加 [[官方](https://code.claude.com/docs/en/agent-sdk/secure-deployment)]。第一次测试用 `tools: []`，让 Claude 不能运行命令。**以后允许运行命令前，必须先解决 API key 的保护问题。**
- 测试使用真实的 API，提示词、MCP 工具说明和返回内容会发送给 Anthropic 或 OpenAI。只能使用虚构内容。

## 4. 真实测试前，M1 要补的内容

> **已完成模拟测试（2026-12-01）**，见 [M1 报告](M1-SIM-REPORT.md) 第 8 节。涉及真实 CLI 的部分还没有测试。下面保留原来的内容。

这些功能都可以先用模拟 agent 测试，不产生 agent 费用：

1. **区分一轮的结果**：成功、失败和中断。M1 现在只有「完成」，**会把失败当成正常结束**。失败后要停止自动发送消息，并请用户处理。
2. **处理不是 C3Code 启动的一轮**：Claude 的后台任务完成后可能会自动开始新一轮 [官方、T3]。M1 现在会忽略它。首次测试关闭内置工具和后台任务；如果仍然出现，就停止团队并记录原因。
3. **保存两家自己的 ID**：把 C3Code 的 turn ID 和 Codex 的 turn ID、Claude 的消息 `uuid` 对应起来，并保存会话或 thread ID。旧的、重复的或顺序不对的事件不能影响新的一轮。
4. **先确认 MCP 可用，再发送第一条消息**：检查连接状态，以及 agent 能看到的工具是否和它的角色完全一致。
5. **测试两个 MCP 协议版本**：M1 只支持 2025-06-18，T3 同时支持 2025-06-18 和 2026-07-28。要确认两个 CLI 实际使用哪个版本，并测试 C3Code 支持的所有版本。
6. **严格处理未知消息**：审批、一轮的状态或工具调用有无法识别的内容时，停止并请用户处理，不能猜测。
7. **停止时关闭程序**：不只中断当前一轮。确认进程检查能用于真实的 CLI，以及通过 SDK 启动的进程。
8. **避免泄露凭据**：检查命令行、子进程的环境变量、日志、数据库、会话文件和临时文件夹。日志里要隐藏凭据和请求头。

> **接口文件核对（2026-12-01）**：`turn/start`、`turn/steer`、`turn/interrupt` 和清理后台命令需要实验接口的说法都符合。**限制可读文件也只能使用实验接口**，用户已决定首次测试只用普通接口，所以不限制读取；`thread/start` 的 `config` 没有固定结构，接口文件不能确认上面的设置项是否有效。见 [核对结果](CODEX-SCHEMA-CHECK.md)。

## 5. 本次没有确认

- 两家是否会等待通知，而不反复查询；是否会正确使用工具，并在需要时结束当前一轮。
- API key 能否按第 3 节的设置工作，以及 Codex 0.172.0 是否支持全部设置。帮助命令不能证明这一点。
- 使用 `setMcpServers()` 或 thread 配置后，凭据会不会出现在会话文件、日志或其他地方。
- `strictMcpConfig` 会不会影响 `setMcpServers()`，以及 Codex 关闭命令工具后还剩哪些工具。
- 两家的真实费用，以及是否允许 C3Code 使用订阅登录。
