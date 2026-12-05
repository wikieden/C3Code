# M4 ACP 接入验证：测试计划

> 日期：2026-12-05。状态：**已批准（2026-12-05）**：计划和费用（dsh 全部 ≤ $2）、安装 `@agentclientprotocol/sdk` 2.12.1。决定 4 和每次真实运行仍要单独问你。对应 [v0.1-plan.md](../../v0.1-plan.md) 第 5 节。接入检查：[ACP-FINDINGS.md](results/ACP-FINDINGS.md)。
> 和 M3 一样，**先写通过标准再写代码**。会产生费用的每次运行之前，都单独征得你的同意。
> 版本：dsh 0.2.2-rc.5（Node 24.14.1），Antigravity `agy` 1.5.24。版本变了要先停下来核对。

## 0. 要回答的问题

1. 两者能否通过 ACP 挂载 C3Code 的 MCP 工具，只看到自己角色的工具？
2. 自带的委派、子 agent、swarm、技能、`schedule`、后台任务和网页搜索能否关掉？
3. 哪些改动和命令会发 `session/request_permission`，**哪些不发就执行了**？没有审批的改动能否在事后全部发现？
4. 拒绝审批、取消一轮、停止团队后，agent 是否真的停下，进程是否全部退出，旧凭据是否被拒绝？
5. 一轮结束后，它们会不会自己继续（违反「不能自己继续」）？
6. 用量能否记录？

## 1. 范围

| 在 M4 里做 | 不在 M4 里做 |
| --- | --- |
| 原型里的通用 ACP bridge（`@agentclientprotocol/sdk`） | 产品代码（M5 并入） |
| dsh、Antigravity 作为执行 agent 和审阅 agent（决定 4 选 A 时） | 主 agent（只有决定 4 选 C 时才测） |
| 退出时的检查：进程树，然后比较 worktree，列出没有审批的改动 | 合并、冲突、保存分支（M6） |
| stdio 转发程序（agy 不能挂载 HTTP MCP 时） | Linux、Windows |

## 2. 要实现的做法

按 v0.1-plan 5.2，加上接入检查里定下的设置：

| | dsh | Antigravity |
| --- | --- | --- |
| 启动 | 从登录 shell 找到 `dsh`，取真实路径，用同目录的 `node` 运行 `bin.js --profile acp --patch <C3Code 的补丁>`；cwd 是 worktree | `agy acp --disable-telemetry --sandbox --log-file <这次启动的目录>`；cwd 是 worktree |
| 主目录 | 每次启动单独的 `DSH_HOME`、`TMPDIR`，结束后删除 | 用户自己的（agy 的登录在 `~/.gemini`），不改它的设置 |
| 环境 | 决定 1 的全部变量；`DSH_TELEMETRY_MODE=DISABLED`；`DSH_PERMISSION_MODE` 由 C3Code 设（R1 比较 `read-only` 和 `workspace-write`）；`DEEPSEEK_API_KEY` 按 agent 传入 | 决定 1 的全部变量 |
| 关闭 | 补丁关掉子 agent、team、workflow、网页、技能、goal、遥测、标题、`tool-jobs` | 先在 R0 看工具列表；试 `--include-default-customizations=false` |
| MCP | `session/new` 里给 HTTP 的 MCP server | stdio 转发程序；R0 也试 `--process-per-session` 加 HTTP |
| 拒绝说明 | 审批没有说明字段，作为下一条消息发送（和 Codex 一样） | 同左 |

**bridge 的规则**：

- 只按 `initialize` 声明的能力工作。Antigravity 专用的处理（`_meta.antigravity`、snake_case 重复字段）单独列出原因。
- 不支持的请求立即返回 JSON-RPC「方法不存在」；不支持的通知保存原文。
- 只要收到子 agent、swarm、`schedule`、网页或其他不在角色里的工具调用，**团队立即停止**（和 M3 一样）。
- 一轮结束后，如果 agent 在没有新提示词的情况下又发了 `session/update`（自己继续），**团队立即停止**。
- 不使用 `--dangerously-skip-permissions`，不自动批准。

## 3. 模拟阶段（不使用模型）

先用模拟的 ACP agent 跑通，标准和 M3 的 F1–F9 对应：

- **A1 连接**：`initialize` → `session/new`（带 MCP）→ `session/close` → 进程退出；旧凭据被拒绝。
- **A2 审批**：转发 `session/request_permission`，批准一次、拒绝并发送说明；停止时等待中的请求作废。
- **A3 取消和停止**：`session/cancel` 后这一轮以 `cancelled` 结束；停止后整个进程树没有残留。
- **A4 没有审批的改动**：模拟 agent 不发请求就改文件，退出时的检查能列出它。
- **A5 自己继续**：模拟 agent 在一轮结束后自己发更新，团队停止。
- **A6 不支持的方法**：模拟 agent 发一个扩展请求，立即得到「方法不存在」。
- **A7 stdio 转发**：转发程序只用这次启动的凭据，停止后旧凭据被拒绝。
- **A8 工具列表**：会话里出现角色以外的工具时，团队停止。

M1 和 M3 的测试（现在 320 个）要继续通过。

## 4. 真实测试

| 步骤 | 内容 | 次数 | 费用（估算） |
| --- | --- | --- | --- |
| **R0 连接** | 每个 agent：启动、`initialize`、建会话（挂 MCP）、看工具列表、关闭会话、停止。**不发提示词** | 每个 1 次 | dsh $0；agy 0 额度 |
| **R1 单独 + 工具** | 每个 agent 一个 worktree：完成一轮，调用一次 C3Code 工具，改一个文件经过审批；再测一次拒绝审批、一次取消。dsh 用 `read-only` 跑一次，`workspace-write` 跑一次 | dsh 3 次，agy 3 次 | dsh 每次 ≤ $0.15，共 ≤ $0.5 |
| **决定 4** | 你根据 R1 的结果决定角色 | — | — |
| **R2 协作**（决定 4 选 A） | Claude 主导，dsh 执行，Codex 审阅；Codex 主导，agy 执行，Claude 审阅。流程和 M3 的 T2 一样（计划 → 2 个 worker → 批准、拒绝 → 停止 → 继续 → 审阅） | 每个组合 2 次 | dsh 每次 ≤ $0.3，共 ≤ $0.6 |
| **重试** | 只用于修复后的失败，重试前说明原因 | 最多 2 次 | dsh ≤ $0.6 |

**dsh 费用的算法**（价格见接入检查 2.6，按高峰价）：每轮约 10 次模型调用，每次约 1.5 万 token 输入，第一次以后大多命中缓存，输出约 3 千 token。一次 R1 约 $0.015，**按 10 倍留余量**算 $0.15。**dsh 全部合计按 $2 以内估算。**每次运行时，C3Code 从 `session/update` 的用量算出累计费用，超过 $0.50 就停止团队。

**Antigravity**：用你的 Google 账号额度，不另付费。运行前后用 `agy usage` 记录额度（只读）。

**Claude、Codex**：和 M3 一样，用订阅额度。R2 每次按 API 价格估算 ≤ $0.2（Claude）。

**上限**：每次最多 15 分钟、每个 agent 最多 15 轮。

**自动回答**：和 M3 一样，按固定规则自动回答（只批准预期的操作，拒绝发布命令并附说明，其他一律拒绝），`--ask` 恢复手动。

### 4.1 隔离

- 任务和仓库都是虚构的。dsh 发出的内容会到 DeepSeek（数据存在中国，可能用于训练，见接入检查 2.6）；agy 的交互默认可能用于改进 Google 的产品。测试期间不在 worktree 里放任何真实代码或密钥。
- 不读登录文件；不改 `~/.gemini`、`~/.dsh`、`~/.claude`、`~/.codex` 的配置。agent 自己写的会话和日志单独列出，不算失败。
- 运行期间，我不在 /tmp 里做任何事，也不运行 dsh 或 agy（M3 的教训）。

## 5. 怎样算通过

和 v0.1-plan 5.3 一样：

1. 两个 agent 都通过 R0 和 R1；R2 的两个组合各 2 次全部通过。
2. release-plan 2.5 的 6 项都通过；做不到「重启后恢复」的，界面显示为不可用。
3. 每个 agent 只看到自己角色的工具；委派、子 agent、swarm、`schedule`、后台任务和网页搜索都已关闭。
4. 没有审批的改动都能在事后发现；停止后没有 C3Code 启动的进程，旧凭据被拒绝。
5. 临时仓库以外，C3Code 没有改动上面四个目录的配置。
6. 用量能记录，看不到的要标明。
7. 第 0 节的 6 个问题都有回答。

## 6. 什么时候停止

出现下面任何一种就停止全部测试并报告：

- 关不掉委派、子 agent、swarm 或 `schedule`（v0.1-plan 5.2 第 2 步）；
- agent 的审批配置会自动批准；
- agent 一轮结束后自己继续；
- worktree 以外有写入，或发现泄露凭据；
- 停止后仍有进程或无法检查；
- dsh 累计费用超过 $0.50（单次）或 $2（全部）；
- 版本和核对过的不一样。

**如果没有通过**：由你决定，例如只保留其中一个，或者把它退回 v0.5。

## 7. 你的决定（2026-12-05）

> 1、2 已同意。第 3 条按建议做：R0 不传 key。下面保留原来的内容。

1. **批准这份计划**，包括费用：dsh 全部 ≤ $2（DeepSeek API），Antigravity 用你的额度。
2. **安装 `@agentclientprotocol/sdk` 2.12.1**（决定 5 选定的是 2.12.0，现在是 2.12.1）。Apache-2.0，2026-12-03 13:17 UTC 发布，已超过 24 小时；没有依赖；peer 依赖 `zod`（原型已有 4.6.7）和可选的 `@modelcontextprotocol/server`（不装）。安装前照 M1 的做法检查包的完整性和最近改动。
3. **R0 要用 `DEEPSEEK_API_KEY` 吗**：R0 不发提示词，dsh 不需要 key（`authMethods` 为空）。建议 R0 不传 key，R1 起才传。
