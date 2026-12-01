from pathlib import Path

def apply(path, pairs):
    p = Path(path); s = p.read_text(encoding="utf-8")
    for old, new in pairs:
        assert s.count(old) == 1, (path, s.count(old), old[:80])
        s = s.replace(old, new)
    p.write_text(s, encoding="utf-8"); print("updated", path, len(pairs))

apply("c3code-approach.md", [
("3. **通用 ACP**：一个适配器覆盖 Gemini CLI、Goose、opencode、DeepSeek Harness 等；严格遵守 ACP 规范，不针对任何 agent 写特例。",
"""3. **通用 ACP**：一个适配器覆盖 Grok Build、Cursor、OpenCode、DeepSeek Harness 等；严格遵守 ACP 规范，不针对任何 agent 写特例。
   - **Grok Build、Cursor 和 OpenCode**（已定，2026-11-30，M4；详细要求见 [release-plan.md](release-plan.md) 2.5）：

     | Agent | 启动命令 | 注意事项 |
     | --- | --- | --- |
     | Grok Build | `grok --no-auto-update agent stdio` | T3 用 xAI 的扩展跟踪后台任务，通用 ACP 看不到这些信息。后台任务可能在取消后继续运行 |
     | Cursor | `agent acp`（ACP Registry 中是 `cursor-agent acp`） | **Cursor 已在 2026-11-30 更名为 Grok Build**。官方说调用 `agent` 的自动化可以继续使用，但没有说明 `agent acp` 的后续安排 |
     | OpenCode | `opencode acp` | 官方 ACP 文档最完整，支持恢复、fork、会话列表，以及一次性允许、始终允许和拒绝 |

     这三个 agent 都标为 `cooperative`，必须使用 worktree 和退出时的 diff 门。"""),
("4. **终端 lane 兜底**：PTY 加 worktree 围栏，`gate_strength = containment`。",
"""4. **终端 lane 兜底**：PTY 加 worktree 围栏，`gate_strength = containment`。
   - **Grok Bot 不属于以上任何一种 lane**（已定，2026-11-30，M4）。它运行在 xAI 的云端电脑上，官方文档里没有找到让外部程序启动或控制它的方法，但它可以作为 **MCP 客户端**连接 C3Code。所以是 **Grok Bot 调用 C3Code**，C3Code 不启动 Grok Bot。要求见 [release-plan.md](release-plan.md) 2.6。"""),
("| **M4 差异化** | 通用 ACP 适配器（含 DeepSeek Harness）、",
 "| **M4 差异化** | 通用 ACP 适配器（含 Grok Build、Cursor、OpenCode 和 DeepSeek Harness）、Grok Bot 通过 MCP 接入、"),
("6. ~~是否接入 DeepSeek Harness~~ **已定（2026-11-30）：作为通用 ACP agent 接入**，要求见 3.3。",
 "6. ~~是否接入 DeepSeek Harness~~ **已定（2026-11-30）：作为通用 ACP agent 接入**，要求见 3.3。\n   **M4 还要支持 Grok Build、Cursor、OpenCode 和 Grok Bot**（已定，2026-11-30）：前三个使用通用 ACP，Grok Bot 作为 MCP 客户端接入。开发前要重新确认 Cursor 和 Grok Build 的合并情况。"),
])

apply("release-plan.md", [
("| **v0.5 更多 agent 和归因** | M4-2 | 通用 ACP（含 DeepSeek Harness）；",
 "| **v0.5 更多 agent 和归因** | M4-2 | 通用 ACP（**Grok Build、Cursor、OpenCode 和 DeepSeek Harness**）；"),
("没有收到审批请求的文件改动也能被发现；精度较低的归因有明确标记 |",
 "没有收到审批请求的文件改动也能被发现；精度较低的归因有明确标记；四个 agent 都通过 2.5 的测试，有任何一个没通过，都要先由你决定怎么处理 |"),
("| **v0.6 多 agent 协作** | M4-3 | 预算硬停；单层委派；任务合同、ContextBundle 和信箱；MCP 和 CLI 双入口 |",
 "| **v0.6 多 agent 协作** | M4-3 | 预算硬停；单层委派；任务合同、ContextBundle 和信箱；MCP 和 CLI 双入口；**Grok Bot 通过 MCP 接入** |"),
("看不到用量的 agent 不显示精确的 token 数 |",
 "看不到用量的 agent 不显示精确的 token 数；Grok Bot 通过 2.6 的安全和连接测试 |"),
("## 3. 功能对照",
"""### 2.5 v0.5：Grok Build、Cursor、OpenCode 和 DeepSeek Harness

四个 agent 共用一个 ACP 适配器，**不写专用分支**。四个都列在发布范围里，但要分别测试和标明支持情况。

| Agent | T3 Code 的接入方式 | C3Code 使用通用 ACP 的主要差距 |
| --- | --- | --- |
| Grok Build | 专用 ACP 适配器，处理 xAI 扩展 | 看不到后台任务和子 agent 的扩展状态 |
| Cursor | Cursor SDK（`@cursor/sdk`） | 实际支持的功能以 `agent acp` 返回的为准 |
| OpenCode | OpenCode 的服务 API | 缺少 ACP 没有提供的 OpenCode 专有功能 |
| DeepSeek Harness | 本地 ACP 命令 | 不支持 transcript 回放和 fork |

**每个 agent 都要通过以下测试**：

1. 创建会话、流式输出、允许和拒绝审批、取消、重启后恢复。对于 agent 没有声明的功能，界面要显示为不可用，不能猜测。
2. 没有审批请求的文件改动，仍然能被退出时的 diff 门发现。
3. **先确认整个进程树已经退出，再做最终的文件快照**。如果还有后台进程，或无法确认是否已经退出，证据就不完整，MergeGate 必须拒绝。脱离原进程树的进程不一定能发现，所以合并前还要再次核对文件内容。
4. 默认不使用跳过审批的参数，例如 `--always-approve` 和 `--yolo`。agent 自己的配置也可能自动批准操作，所以「没有收到审批请求」不能证明操作经过批准。
5. 对于不支持的扩展**请求**，立即返回标准的 JSON-RPC「方法不存在」错误，不能让 agent 一直等待；不支持的通知要保存原文。例如，Cursor 以前的 ACP 文档列出了需要客户端回复的 `cursor/ask_question` 和 `cursor/create_plan`（来自搜索摘要，原页面现在会跳转到 Grok Build 文档），要实际测试。
6. 使用用户已经安装并登录的 CLI，不自动下载 ACP Registry 里的程序。记录测试过的版本、实际执行的文件和 `initialize` 返回的信息。真实测试可能产生费用，运行前要先征得同意。

**Cursor 更名为 Grok Build**（截至 2026-11-30）：

- **官方已确认**：[Cursor 已更名为 Grok Build](https://grok.com/news/cursor-is-now-grok-build)，Grok Build 的终端产品已经加入 Cursor 的 agent harness，调用 `agent` 的自动化可以继续使用。从 12 月 7 日起，在 Slack、GitHub、Linear、Jira 等应用中，要用 `@Build` 代替 `@Cursor`；**这个日期不是 CLI 的停用日期**。
- **没有找到官方说明**：`cursor-agent` 和 `agent acp` 会保留多久、两个 CLI 会不会合并成一个程序，以及 `CURSOR_API_KEY`、`@cursor/sdk`、登录信息和 `~/.cursor` 会有什么变化。
- **处理方法**：暂时保留 Cursor 和 Grok Build 两个独立入口，账号和凭据也分开。v0.5 开发前和发布前各核对一次。如果确认两者已经合并，就合并入口，同时保留原有会话、配置和证据记录；**不能只根据名称判断它们是同一个程序，也不能自动共用凭据**。如果 `agent acp` 停止支持，先由你决定是否从发布范围中移除。

### 2.6 v0.6：Grok Bot 通过 MCP 接入

**连接方向**：

```
Grok Build / Cursor / OpenCode / DeepSeek Harness：C3Code ──启动并控制──▶ agent（ACP）
Grok Bot（运行在 xAI 的云端）：                    Grok Bot ──调用──▶ C3Code（MCP）
```

T3 Code 也把 Grok Bot 当作外部 MCP 客户端。所以 C3Code 不能把它选作线程的 agent 或 verifier，也不能启动或停止它。它发起的任务由 C3Code 里的 agent 执行，并照常使用 worktree、预算、证据、verifier 和 MergeGate。

**连接条件**：根据 [Grok Bot 的 MCP 文档](https://docs.grok.com/grok-bot/mcp)，它支持 Streamable HTTP 和 OAuth 2.1 + PKCE。官方文档提到，添加私有网络里的服务器需要用户批准，但没有说明它如何访问用户的局域网。**云端的 Grok Bot 一般不能直接访问本机或普通局域网地址**，而 C3Code 的云中继要到 v1.0 以后才考虑。所以 v0.6 默认关闭这个功能；用户必须自己提供能连接到 C3Code 的 HTTPS 地址，例如反向代理或隧道。C3Code 不会自动对外开放端口。

**安全要求**：

1. 只对外开放 MCP 和 OAuth 必需的地址，不开放 Web 界面、内部 RPC 或其他接口。MCP 凭据只能用于 MCP，也不能换取其他权限。
2. 使用 OAuth + PKCE，凭据会过期，也可以撤销；撤销后立即停止新请求，并关闭已有连接。不支持长期有效的固定 token。
3. 默认只读。用户选择允许的项目后，才能授权启动任务；权限模式、预算和并行数量都有上限。
4. Grok Bot **不能**批准操作、提高权限、修改设置、读取密钥、给出 verifier 结论，也不能绕过或操作 MergeGate。
5. 官方文档说明，连接的应用会**供账号下的所有 Bot 使用**。C3Code 不能假设自己能区分是哪个 Bot 发起的请求，授权页面必须说明这一点。只读权限也会把允许项目的内容发送到 xAI 的云端，授权前也要说明。
6. 请求可以安全重试，并有频率限制和审计记录。Grok Bot 提交的内容一律视为不可信输入。
7. Grok Bot 还不支持 MCP Events 和 webhook，因此通过查询获取任务状态。仅就这一点来说，不需要 T3 为 MCP Events 打的补丁；但基础 MCP 和 OAuth 能否用未打补丁的 Effect 正常连接 Grok Bot，**还要实际测试**。

**发布前测试**：实际连接 Grok Bot；拒绝未登录、凭据过期或已撤销、项目不在允许范围内、权限不足和超出预算的请求；重复请求只创建一个任务；确认 Web 界面和内部 RPC 不能通过公开地址访问。测试需要 Grok Bot 账号，也可能产生费用，要先征得你的同意。

---

## 3. 功能对照"""),
("| DeepSeek Harness | ✅ 可作为本地 ACP 命令 | ✅ 通过社区 TUI 和 hook | v0.5 |",
"""| DeepSeek Harness | ✅ 可作为本地 ACP 命令 | ✅ 通过社区 TUI 和 hook | v0.5 |
| Grok Build | ✅ 专用 ACP 适配器 | ✅ | v0.5，通用 ACP |
| Cursor（已更名为 Grok Build） | ✅ Cursor SDK | ✅ | v0.5，通用 ACP；开发前重新核对 |
| OpenCode | ✅ OpenCode 服务 API | ✅ | v0.5，通用 ACP |
| Grok Bot（调用宿主，不由宿主启动） | ✅ 外部 MCP 客户端 | — | v0.6，MCP；需要用户提供 HTTPS 地址 |"""),
("Claude Code 和 Codex CLI 由用户安装，不固定为 npm 依赖。",
 "Claude Code、Codex、Grok Build、Cursor、OpenCode 和 DeepSeek Harness 的 CLI 都由用户安装，不固定为 npm 依赖。Grok Bot 是云端服务，不需要安装 CLI。"),
])

apply("mechanisms-orca-vs-t3.md", [
("| 通用 ACP lane（含 DeepSeek Harness，cooperative，worktree + 退出时的 diff 门） | T3 + Viden | M4 |",
 "| 通用 ACP lane（Grok Build、Cursor、OpenCode 和 DeepSeek Harness；cooperative，worktree + 退出时的 diff 门） | T3 + Viden | M4 |\n| Grok Bot 作为外部 MCP 客户端（OAuth、默认只读、不能批准或合并） | T3 + 自研 | M4 |"),
])
