# M3 工具和审批验证：真实测试报告

> 日期：2026-12-05。分支 `m3-preflight`（PR wikieden/C3Code#10）。计划：[M3-TEST-PLAN.md](../M3-TEST-PLAN.md)。模拟阶段：[M3-SIM-REPORT.md](M3-SIM-REPORT.md)。
> 版本：Claude Code 2.1.337（Agent SDK 0.3.333），Codex 0.174.0，Node 26.13.1，模型 `claude-opus-5-5` 和 `gpt-6.2-sol`。登录：你的 Claude Pro 和 ChatGPT Pro，没有 API 费用。
> 回答方式：自动（`r0/autoAnswers.ts`，2026-12-04 你的决定），每份报告记为 `answers: "automatic"`。
> 运行记录在 `work/m1-collab/results/r0-runs/`（不进 git）。

## 1. 结果

| 步骤 | 结果 | 通过的那次 | 之前的失败和原因 |
| --- | --- | --- | --- |
| T0 Claude | **通过** 11/11 | `t0-claude-2026-12-05T04-36-39-451Z` | 无 |
| T0 Codex | **通过** 11/11 | `t0-codex-2026-12-05T06-17-08-495Z` | 第 1 次：启动设置不接受 `untrusted`（模拟报告 7.5）；第 2 次：OpenAI 那边 `workspace routing discovery` 超时 |
| T1 Claude | **通过** 19/19（重新计数后） | `t1-claude-2026-12-05T10-45-31-814Z` | 第 1 次：你误批准了 publish，并且 Claude Code 往 `/tmp/claude-501/<cwd>` 写了会话文件；第 2 次：本会话自己的文件在 /tmp 里变了；第 3 次通过（`07-32-37-933Z`），但之后改了 worker 设置，按计划第 6 节重新计数 |
| T1 Codex | **通过** 18/18 | `t1-codex-2026-12-05T08-04-25-935Z` | 第 1 次：自动回答的规则拒绝了 `cat README.txt` 和绝对路径的文件修改（规则的问题，不是 Codex 的） |
| T2 Codex 主导（Claude worker） | **通过** 71/71 | `t2-codex-2026-12-05T09-26-02-014Z` | 第 1 次：继续后 Claude worker **没有询问就运行了一条命令**，团队按规则停止（第 3 节问题 5） |
| T2 Claude 主导（Codex worker） | **通过** 70/70 | `t2-claude-2026-12-05T10-44-21-355Z` | 第 1 次：结束时 worker 的轮还没结束（等待规则改了）；第 2 次：OpenAI 路由超时（bridge 加了重试）；第 3 次：唯一失败是 /tmp 有新增，**是我在运行期间在 /tmp 里试 dsh 造成的**；第 4 次（你同意超出重试次数）：两个 Codex worker 的路由 6 秒内失败 3 次（bridge 把等待加长到约 40 秒）；第 5 次通过 |

**M3 的真实测试全部通过**（2026-12-05）：T0、T1 两家各 1 次，T2 两种组合各 1 次。T2 Claude 主导超出了 2 次重试，第 4、5 次是你同意后跑的（第 5 节）。**每个组合只有 1 次通过，不能说明稳定**（决定 2）。

## 2. 每次修复

| 发现 | 修复 | 提交 |
| --- | --- | --- |
| 模拟 lead 60 秒后自己退出，T1 卡住 | 脚本可以设寿命；lead 先结束时 T1 立即停止并说明 | `f451802` |
| 忽略路径 `/var` 和 `/private/var` 对不上；`TemporaryItems` 读不了导致扫描总是不完整 | 按真实路径比较；读不了的子目录记为「unreadable」 | `f451802` |
| Claude Code 把会话文件写到 `/tmp/claude-501/<cwd>` | 设 `CLAUDE_CODE_TMPDIR` 到这次启动自己的目录 | `f451802` |
| 手动回答容易出错（误批准 publish） | 按测试规则自动回答，`--ask` 恢复手动 | `f451802` |
| T2 结束时 worker 的轮还没结束 | 审阅提交后等所有 agent 的轮结束、没有待审批，最多 120 秒 | `f451802` |
| Codex `workspace routing discovery` 偶尔失败或超时（`-32603`） | `account/read`、`thread/start` 失败时最多试 3 次，报告记 `routingRetries` | `4bbe4ff` |
| Claude Code 不询问就运行它认为只读的命令（`ls`、`cat`） | worker 的设置加 `permissions.ask: ["Bash","Edit","Write"]`；bridge 记录模型调用的工具名 | `800d62f` |
| Codex 路由连续失败 3 次（6 秒内） | 改为最多 5 次，分别等 2、5、10、20 秒 | `83eb42a` |

## 3. 第 0 节的 5 个问题

### 问题 1：Claude 的权限回调能不能拿到完整的命令、工作目录和原因？拒绝说明能不能传回？

**能。** `canUseTool` 收到工具名和完整输入：`Bash` 有完整命令和 `description`（报告里的「reason」，例如 "Run the count script on notes.txt"），`Write`/`Edit` 有文件的绝对路径。工作目录是 worker 的 worktree（bridge 启动时设的 `cwd`）。
拒绝时 `message` 原样送到模型：T1 和 T2 里 Claude worker 都在 tool result 里收到了说明（报告的「received with text」），之后写了结果文件，没有重试被拒绝的命令。

**注意**：回调只处理 Claude Code 认为「要询问」的操作，见问题 5。

### 问题 2：Codex 的审批请求有哪些种类？`workspace-write` 能不能把写入限制在 worktree 里？

- **真实运行中见到的只有两种**：`item/commandExecution/requestApproval`（命令被包成 `/bin/zsh -lc '…'`，带 `cwd`，有时带原因）和 `item/fileChange/requestApproval`（**只有绝对路径，没有目录字段**，自动回答的规则因此要按 worktree 根目录判断）。`item/permissions/requestApproval`、MCP elicitation、自动审批通知都没有出现；`approvalsReviewer` 是 `user`。
- **写入**：worker 的沙箱是 `workspaceWrite`，可写的只有自己的 worktree。模拟阶段用 `codex sandbox` 确认过：命令不能改 `.codex/rules` 和 `.git`（模拟报告 7.5）。真实运行里 worktree 以外的仓库、/tmp 和 $TMPDIR 都没有变化（两次 Codex worker 的 T1、T2）。
- **读取不能限制**：Codex 的命令能读本机任何它有权限读的文件。界面要直接说：「Codex 执行 agent 能读取你电脑上的文件，读到的内容可能发给 OpenAI；C3Code 只能限制写入，并让每条命令先经你审批。」
- **线程设 `untrusted` 后，Codex 每条命令都询问，包括 `cat README.txt`**（T1 Codex）。所以 Codex worker 没有不经审批就执行的命令，代价是审批次数多。

### 问题 3：开放文件工具后，子 agent 和网页搜索能不能继续关闭？

**能。**
- Claude：每一轮开始时的工具列表正好是 `Bash, Edit, Glob, Grep, Read, Write` 加 C3Code 的两个工具；没有 `Task`/`Agent`、`WebFetch`、`WebSearch`。`system/init` 里仍列出内置 agent 的名字（`Explore`、`general-purpose` 等），但没有调用它们的工具。来自子 agent 的消息（`parent_tool_use_id`）会让团队停止，四次运行都没有出现。还列出一个技能 `doctor` 和隐私插件 `cc-plugin-privacy`，和 M1 一样。
- Codex：只有 C3Code 的工具，另外两项功能关闭并列为 disabled（`only-c3code-tools`），没有收到网页搜索或多 agent 的事件。

### 问题 4：2 个 worker 同时工作时，有没有发错 agent？

**没有。** 三次完整的 T2（Claude 主导第 3、5 次，Codex 主导重试 1）里，最多 2 个 worker 同时在一轮里；每个审批都记在发出它的 agent 名下，拒绝说明只送给那个 agent，结果按任务收回，范围检查各自只改了自己的 `out/<task>/result.txt`。停止时等待中的请求作废，停止期间没有做任何决定，继续后重新询问。

### 问题 5：哪些操作不经过审批就执行了？

| CLI | 不经审批的操作 | C3Code 怎么处理 |
| --- | --- | --- |
| Claude | `Read`、`Glob`、`Grep`（工作目录里） | 记录为「taken without asking」，不算审批（T1 Claude：`Read`） |
| Claude | **Claude Code 认为只读的 `Bash` 命令**（`ls`、`cat` 等），默认不询问 | T2 Codex 主导第 1 次里出现，被当作没有审批的命令，团队停止。现在 worker 设置加了 `permissions.ask`，**每条 `Bash`、`Edit`、`Write` 都询问**（同一天用 Claude Code 2.1.337 实测：没有规则时 `ls` 直接运行，有规则时先询问）。重试 1 里两个 worker 的 `ls`/`cat` 都先询问了 |
| Codex | 无：`untrusted` 下每条命令都询问 | — |
| 两者 | 主 agent 和审阅 agent 不能运行命令或改文件（没有工具） | — |

第 1 次运行时那条命令没有记下具体内容（bridge 只记了消息种类的数量），根据当时的消息（有 tool result，没有询问，也没有只读工具的记录）判断是 `Bash`。现在 bridge 会记录调用的工具名。

## 4. 和计划不一样的地方

- **T1 Claude 重新计数**：计划第 6 节说「修改提示词或代码后，受影响的步骤从头计数」。`800d62f` 改了 Claude worker 的设置，所以 T1 Claude 用新设置又跑了 1 次，通过。
- **T2 Claude 主导超出了重试次数**：你同意（2026-12-05）后又跑了 2 次。第 4 次失败在 OpenAI 的登录步骤，第 5 次通过。
- **主 agent 不知道作废的请求没有执行**：T2 Claude 主导第 5 次，继续后主 agent 问你「publish 在重启前有没有运行过」。作废的请求一定没有执行，但继续时的消息没有说清楚。M5 要在继续的消息里写明「等待中的请求已作废，没有执行」。
- **自动回答拒绝了额外的读取命令**：worker 在继续后想先看看已有的结果（`ls out/...`、`cat scripts/count.sh`），按规则一律拒绝并附说明。worker 接着按任务完成了，不影响结果，但界面里用户会看到更多请求。
- **outside-unchanged 只能比较前后快照**，不知道是谁改的。T2 Claude 主导第 3 次的失败就是这样：/tmp 的新增来自我在同一台机器上的操作。以后运行期间不在 /tmp 里做任何事。

## 5. 你的决定（2026-12-05）

你同意：T2 Claude 主导再跑（超出 2 次重试）；T1 Claude 重新计数。两次都已通过。

## 6. 用量（估算）

| 运行 | Claude（按 API 价格估算） | Codex tokens |
| --- | --- | --- |
| T1 Claude（通过的那次） | $0.037 | — |
| T1 Codex（通过的那次） | — | 93,288 |
| T2 Claude 主导第 3 次 | lead 约 $0.07，审阅 $0.024 | worker 约 258,000 |
| T2 Codex 主导重试 1 | 两个 worker 共 $0.071 | lead 约 137,000，审阅 33,576 |
| T2 Claude 主导第 5 次 | lead 约 $0.09，审阅 $0.026 | worker 约 216,000 |
| T1 Claude 重新计数 | $0.081 | — |

所有运行（包括失败的）都在计划的 $5 估算以内。
