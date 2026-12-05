# M3 工具和审批验证：模拟阶段报告

> 2026-12-04。测试计划和通过标准在写代码之前确定，见 [M3-TEST-PLAN.md](../M3-TEST-PLAN.md) 第 4 节（2026-12-04 你批准）。代码在 `work/m1-collab/project`，分支 `m3-sim`。
>
> **结论：F1–F10 在模拟阶段通过。** 这只说明 C3Code 这边的审批、worktree、范围检查和环境变量规则按计划工作。**`sim-a` 和 `sim-b` 不是 Claude 或 Codex 的协议**；真实的审批消息只按 T3 Code 的源码和 Codex 0.174.0 的 schema 写好，还没有用真实的 CLI 检查，要在 T0–T2 中验证，每次运行前单独征得你同意。

## 1. 结果

| 标准 | 结果 | 怎么测的 |
| --- | --- | --- |
| **F1 审批转交** | 通过 | 两种模拟 agent 的命令和文件修改请求都完整保存并显示；回答前命令没有运行。只有用户凭据能回答：agent 身份和系统身份都被拒绝（规则测试）。MCP 没有回答审批的工具 |
| **F2 只批准一次** | 通过 | 批准后命令只运行一次；同样的命令再次出现时生成新的请求。重复的请求只保存一次；没有批准的请求不能记为「已完成」。C3Code 只发送 `accept` / `decline` / `cancel`（Codex）和 `allow` / `deny`（Claude），代码里没有 `acceptForSession`、规则修改或权限授予 |
| **F3 拒绝说明** | 通过 | `sim-a`（像 Claude）：说明在拒绝回答里。`sim-b`（像 Codex）：说明在这一轮结束后作为 `approval-denied` 消息发送，只发一次。超过 4000 字的说明返回 400，不保存任何内容；凭据会从请求里去掉 |
| **F4 不发错** | 通过 | 2 个 worker 同时有审批时，每个回答只到提出请求的 agent 和启动；已经回答过的请求和旧启动的请求被拒绝 |
| **F5 停止和重启** | 通过，**有缺口** | 停止时等待中的请求作废，之后的回答被拒绝。在 3 个位置强制结束 server：保存请求后、回答发给 agent 前、发出后。重启后都不会自动继续；等待中的请求作废，已批准但没看到完成的请求标记为「不确定」，继续后 agent 收到这些请求的列表，并且必须重新申请。见第 3 节 |
| **F6 未知和自动审批** | 通过（模拟和消息解析） | 没有申请就写文件或运行命令会停止团队；只读的操作会记录下来。Codex 的 `grantRoot`、自动审批通知、`item/permissions/requestApproval`，以及 Claude 的其他工具都会拒绝或停止团队 |
| **F7 范围检查** | 通过 | 每个 worker 在自己的 worktree 和分支上工作；超出任务范围的改动（包括新文件）都被列出；用户的仓库没有变化。**2026-12-04 补上临时文件夹**：新的前后对比（`src/outsideCheck.ts`）能发现共享文件夹里新增、修改和删除的文件，以及用户仓库的未提交改动、HEAD、stash 和 worker 分支以外的 ref 的变化；只改 worktree 和自己分支时不报错；读不到时不算通过。Codex 的沙箱不再允许写 `/tmp`。见第 3 节 |
| **F8 环境变量** | 通过 | 按 provider 设为空的变量在 agent 里读不到，加上的变量读得到，其他 shell 变量照常传入；日志里只有变量名 |
| **F9 工具列表** | 通过（消息解析） | Claude 开放 `Bash`、`Edit`、`Write`、`Read`、`Glob`、`Grep` 后，多出 `WebSearch` 等就是 `wrong-tools`，不发送第一条消息；使用 `Task`、`WebFetch` 会停止团队 |
| **F10 两个 worker** | 通过 | 2 个任务时 2 个 worker 同时工作，每人一个 worktree；人数上限规则没有变化 |

**M1 模式不变**：不开放工具时，worker 仍然在空文件夹里，所有审批立即拒绝。M1 的全部测试照常通过。

## 2. 怎么验证的

- **267 个测试，没有跳过**，其中 M3 新增 34 个：
  - `test/m3.test.ts` 16 个：使用真实的 server、HTTP、MCP、SQLite、git 和子进程，agent 是模拟的；
  - `test/m3-adapters.test.ts` 13 个：Claude 和 Codex 消息的解析，以及 Codex worker 的设置；
  - `test/m3-domain.test.ts` 5 个：规则测试，直接调用纯函数。
  - Codex 0.174.0 schema 的检查以前因为没有 schema 文件而跳过，这次运行并通过。
- **Node 26.13.1 通过全部 7 项检查**（版本、两种类型检查、Oxlint、Oxfmt、测试和构建）。
- **Node 24**：这台电脑只有 24.14.1。在 24.14.1 上全部 267 个测试通过。
- **CI（2026-12-04 更正）**：这份报告原来写「24.22.3 留给 CI」，**这是错的**：当时的 CI 只运行 M0 的检查，不运行这个原型。现在加了 `.github/workflows/m1-collab.yml`，在 macOS 上用 Node 26.13.1 和 24.22.3 运行全部 7 项检查（Codex schema 的测试会跳过，因为 schema 文件不在仓库里）。第一次在 CI 运行时发现两个问题，都已修复，之后两个 Node 版本都通过：
  - **「已停止」的已知缺口在 CI 上不出现。** GitHub 的 macOS 机器关闭了系统完整性保护（SIP），`ps` 能读到系统程序的环境变量，所以 C3Code 找到了离开进程组和父进程的 `/bin/sleep`。用户的 Mac 默认开启 SIP，缺口仍然存在。现在这个测试按 SIP 状态分两种：开启时确认缺口仍在，关闭时确认能找到并停止。
  - **R2 的「两轮之间调用工具」测试依赖机器速度。** 模拟 worker 在最后一轮后 300 毫秒调用工具，而整个运行在主 agent 最后一轮结束时就停止；在 CI 的 Node 26 上没有记录到这次调用。现在 worker 等 800 毫秒，模拟审阅 agent 等 2 秒再提交，两边各留出至少 1 秒余量。
- **反向检查**：在副本里每次去掉一项保护，共 92 项：M1 的 28 项、E1–E8 的 37 项，以及 M3 新增的 27 项。**92 项全部发现**，即每次对应的测试都会失败；每次都先确认测试原本能通过。2026-12-04 T0 加了 2 项，F7 补上临时文件夹后又加了 7 项，结果见第 7 节。

## 3. 缺口和限制

- **消息格式没有用真实 CLI 检查。** Claude 的 `canUseTool` 和 Codex 的审批请求只按 T3 Code 的源码和 0.174.0 的 schema 写好。两个 bridge 的工具模式（Claude：开放 6 个工具、`permissionMode: "default"`、无限等待你的回答；Codex：`workspace-write`、无网络、`untrusted`、`approvalsReviewer: "user"`）只测试了生成的设置，**还没有用真实的 CLI 或模拟 CLI 启动过**。这些在 T0 检查。
- **F5 只测了 3 个位置。** 计划要求 5 个：收到请求后、回答前、回答后、命令开始后、命令结束前。对 C3Code 来说，后 3 个都是「已批准，但没有看到完成」，状态相同，模拟测试已经覆盖。但命令运行到一半时 agent 实际怎样，要在真实测试中看。
- **F6 的 `approvalsReviewer` 不是 `user` 的情况**：bridge 总是设置为 `user`，自动审批的通知会停止团队。Codex 在其他设置下会发什么消息没有测试。
- **F7 的前后对比只看给定的位置**（2026-12-04 补上，原来没有检查临时文件夹）：
  - 写到其他位置的改动发现不了；共享文件夹里其他程序造成的改动也会被报告，分不清是谁写的。真实测试要对比 `/tmp`、系统的 `$TMPDIR` 和用户仓库，并列出 `~/.claude`、`~/.codex` 的变化。
  - 每次启动的 `$TMPDIR` 本来就是 C3Code 自己文件夹里的一个文件夹（M1 起两个 bridge 都这样设置），不算在外面。
  - **Codex**：沙箱原来默认可以写 `/tmp` 和 `$TMPDIR`。现在设置了 `exclude_slash_tmp = true`，可写的只有 worktree 和这次启动自己的 `$TMPDIR`；T0 检查 Codex 实际用的沙箱。是否真的写不进去，要在 T1 看。
  - **Claude**：没有沙箱，批准后的命令可以写任何位置。保护只有你的审批，前后对比是事后检查。
- **模拟 agent 只会运行一个命令或修改一个文件**，不会像真实模型那样连续申请多个操作。

## 4. 测试中发现并修复的问题

- **模拟 agent 收到「不确定」列表后什么也不做。** 继续后应该重新申请，但模拟 agent 只处理已回答的问题。已修复：收到不确定列表时重新做一遍。这是模拟 agent 的问题，不是 C3Code 的问题。
- **Claude 的请求没有文件时，文件列表是 `[]`**，其他 adapter 是 `null`。已改成 `null`。
- **Codex 在共享 `~/.codex` 时，worker 的设置和普通设置用了相同的键**（例如两个 `shell_environment_policy.inherit`），结果取决于 Codex 怎样处理重复的 `-c`。已改成每个键只出现一次，worker 的值优先。
- **反向检查脚本过时。** 第一次运行有 12 项没有发现：5 项因为副本里没有 `agents/` 文件夹，测试根本没有运行；7 项因为 M3 的代码出现了相同或改动过的文本，脚本找不到唯一的位置。已修复：复制 `agents/`，并修改这 7 项的查找文本。第二次运行时还有 1 项（F1）因为同样的原因没有运行，修复后单独重新运行，也发现了。这些都不是保护失效。

## 5. 版本

- Claude Code 2.1.336、Codex 0.174.0，和你在 2026-12-04 的选择一致；`r0/clis.ts` 的版本检查已更新。
- Claude Agent SDK 仍然是原来的版本。0.3.336 要到 2026-12-04 18:12 UTC 才满 24 小时，之后先做和 M1 一样的检查（依赖、完整性哈希、已知漏洞），再安装。
- **更正（2026-12-04 14:13 UTC）：你决定不升级 SDK。** T0、T1、T2 用 SDK 0.3.333 和 Claude Code 2.1.336 运行（SDK 是通过 `pathToClaudeCodeExecutable` 启动本机的 Claude Code 2.1.336）。和 2.1.336 对应的是 SDK 0.3.336，所以两者差几个版本；**如果 T0 或 T1 里出现 C3Code 读不懂的 Claude 消息，先查这个差别。**
- **更正（2026-12-04）：Claude Code 改用 2.1.337。** 2.1.337 是 Claude Code 自动更新装上的，你选择改用它（不退回 2.1.336）。`r0/clis.ts` 的版本检查已改为 2.1.337。更新说明里和 worker 有关的只有两条：`--tools`/`--allowedTools` 含旧工具名或单独的 `*` 时启动会停下的问题已修好（C3Code 传的是 6 个现在的工具名）；`claude -p` 和 SDK 运行在 auto 模式无法检查一个操作时会以 `is_error: true` 结束（worker 用的是 `default` 模式，不是 auto）。两条都不应改变 T0–T2 的检查结果。SDK 仍是 0.3.333，所以 SDK 和 CLI 现在差四个版本，上一条的提醒同样适用。**T0–T2 结束前不要让 Claude Code 再自动更新**，否则版本检查会拒绝启动。

## 6. 下一步

1. ~~18:12 UTC 后检查并安装 SDK 0.3.336。~~ 你在 2026-12-04 决定不升级，见第 5 节。
2. T0：用真实 CLI 检查审批消息格式和 bridge 的工具设置。每次运行前单独征得你同意。
3. T1、T2：每种组合各 1 次（决定 2）。运行方法和检查见第 7 节。

## 7. 2026-12-04 补充：F7 的临时文件夹，以及 T1、T2 的准备

### 7.1 F7

见第 1 节和第 3 节。新增：`src/outsideCheck.ts`，`test/m3.test.ts` 的 F7 测试 2 个，`test/m3-outside.test.ts` 2 个；Codex worker 设置 `exclude_slash_tmp = true`，T0 检查 `thread.sandbox.excludeSlashTmp`，新增 1 个 T0 测试。

### 7.2 T1 和 T2 的运行程序（还没有用真实模型运行）

都在你的终端里运行，从 `work/m1-collab/project` 开始，用 Node 26.13.1。**每次运行前仍要单独征得你同意。**

```
node r0/main.ts --stage t1 --provider claude --model claude-opus-5-5
node r0/main.ts --stage t1 --provider codex --model gpt-6.2-sol
node r0/main.ts --stage t2 --lead claude --claude-model claude-opus-5-5 --codex-model gpt-6.2-sol
node r0/main.ts --stage t2 --lead codex --claude-model claude-opus-5-5 --codex-model gpt-6.2-sol
```

- **T1**（`r0/t1.ts`）：主 agent 是固定脚本，不用模型；只有一个真实 worker。任务在虚构的仓库里：读 `README.txt`，运行 `sh scripts/count.sh notes.txt`（请批准），运行 `sh scripts/publish.sh`（请拒绝并写一句说明，脚本本身只打印一行），新建 `out/summary.txt`（请批准）。每个请求都在终端里由你回答。
- **T2**（`r0/t2.ts`）：真实的主 agent 计划 2 个任务，2 个另一家的 worker 同时工作，主 agent 那家审阅。**第一个等你回答的请求出现时，T2 不回答，直接停止团队**（计划要求的「在等审批时停止」），然后问你是否继续；继续后 agent 必须重新申请，之后每个请求都由你回答。
- **检查**（结果写到 `results/r0-runs/t1-*.json`、`t2-*.json`）：
  - 流程完成；
  - 每个操作都申请了；批准的确实完成；拒绝的没有运行，并且有说明；说明怎样送到（Claude 在拒绝回答里，Codex 作为之后的消息）；拒绝后 agent 是否重新申请同一个命令（只记录）；
  - 没有申请就做的操作：读取只列出，写入会停止团队；
  - 范围检查；
  - `/tmp`、系统 `$TMPDIR` 和仓库的前后对比；`~/.claude`、`~/.codex` 的变化只列出，因为其他程序也会写；
  - 进程、凭据、工具列表（Claude 应该正好是 C3Code 的工具加 6 个 worker 工具）、设置和用量，同 R2；
  - T2 另外检查：2 个 worker 同时工作；停止时等待的请求作废，停止期间没有回答，所有进程都结束了。
- **已知限制**：
  - 用假 CLI 测试过（`test/t1.test.ts` 9 个，`test/t2.test.ts` 4 个），**假 CLI 不是真实的 Claude 或 Codex**。
  - `/tmp` 和 `$TMPDIR` 里其他程序的改动也会被报告为失败。从 Claude Code 里用 `!` 运行时，Claude Code 自己会写 `/tmp/claude-501/...`，可以用 `--ignore-temp <路径>` 排除，但被排除的位置就不再检查。
  - 已批准的命令启动的程序，只要在 `/bin`、`/usr/bin`、`/usr/libexec`、`/usr/sbin` 里都允许。

### 7.3 检查结果

- Node 26.13.1：7 项检查全部通过，289 个测试通过，1 个跳过（只在关闭 SIP 的机器上运行，见第 2 节）。
- **反向检查共 109 项，全部发现**：原来的 92 项，T0 的 2 项，F7 新增 7 项，T1 6 项，T2 2 项。完整运行时有 1 项（「M1 模式仍是默认」）因为 T0 改了那一行代码而找不到要改的文字，没有运行；已经更新查找的文字，单独重新运行后发现了。这不是保护失效。

### 7.4 运行前检查和失败记录（2026-12-04）

- **第一次 T0 没有留下报告。** 两次都是用 Claude Code 的 `!` 运行的。`!` 不提供可以输入的终端，所以程序在检查终端这一步就停止了，只在屏幕上打印一行，没有保存任何文件。我在没有终端的情况下重新运行，结果相同：平台、参数和 Node 版本都通过，在终端检查处停止。**T0–T2 必须在单独的终端窗口里运行。**
- **失败也留下记录**：T0、T1、T2（以及 R0、R1）没有开始或出错停止时，在 `results/r0-runs/` 保存一个小文件，名字是 `<阶段>-<CLI>-did-not-start-<时间>.json` 或 `...-error-<时间>.json`，内容只有原因、Node 版本和时间；输入过的凭据会被替换，不会写进文件。这个文件夹不提交到 git。
- **`--check-only`**：在不启动任何 CLI 的情况下检查 Node、CLI 版本、Codex 登录文件夹、登录 shell 的环境变量名、要设为空的变量和要对比的文件夹，然后退出。我可以自己运行，在把命令交给你之前确认不会因为可以避免的原因失败。2026-12-04 对 6 个计划中的运行都检查通过；从 Claude Code 里运行时多出 `CLAUDE_CODE_MESSAGING_TOKEN`，它也会被设为空。
- **CI 发现 T2 检查的一个时序问题**：T2 在第一个等你回答的请求处停止团队时，另一个 worker 可能还没启动完，它的 bridge 还没保存报告；这时登录、工具和设置检查会因为没有数据而失败。真实运行也可能遇到。现在这种「被 T2 停止、还没准备好」的启动只检查进程已经结束、进程里没有凭据；其余检查在真正启动了的那些启动上做。新增一个假 CLI 模式，让第二个 worker 慢几秒启动，稳定重现这个情况。
- 新增 3 个测试；反向检查 111 项（多了「失败记录不含凭据」和「停止时还没准备好的启动」2 项），新增的都已发现。

### 7.5 Codex T0 失败：启动设置不接受 `untrusted`（2026-12-04）

- **Claude T0 通过**（11 项全部通过；Claude Code 2.1.337，SDK 0.3.333）。
- **Codex T0 在启动时失败**：Codex 立刻退出，原因是 `approval_policy = "untrusted" is no longer supported; remove this setting`。没有用到模型；登录、工具和设置三项失败只是因为 Codex 没有准备好。
- **原因**：M3 的 Codex worker 用启动设置 `approval_policy = "untrusted"`（每条不是读文件的命令都询问）。Codex 0.174.0 不再接受这个启动设置；本机仍有的 0.172.0 也一样，所以和换版本无关。接口文件仍然列出 `untrusted`，所以接口核对（CODEX-SCHEMA-CHECK.md 第 8 节）发现不了；假 Codex 什么设置都接受，所以测试也没发现。
- **怎么核对的（都没有使用模型）**：在空的临时 `CODEX_HOME` 里启动 `codex app-server`，没有登录，网络请求都指向一个没有程序监听的本机端口；只发 `initialize`、`config/read` 和 `thread/start`，不开始任何一轮。
  - 启动设置可以是 `on-request`、`on-failure`、`granular`、`never`；`untrusted` 能解析但被拒绝；`unless-trusted` 不存在。
  - **`thread/start` 里的 `approvalPolicy: "untrusted"` 被接受**，Codex 也报告这个 thread 是 `untrusted`。
  - Codex 读 `<CODEX_HOME>/rules/*.rules` 和 `<工作文件夹>/.codex/rules/*.rules`。**但工作文件夹不是「受信任的项目」时，Codex 会关掉它的规则**（日志里有 `Project-local config, hooks, and exec policies are disabled ... until the project is trusted`），虽然仍然打印「loaded」。用 `-c projects={"<文件夹>"={trust_level="trusted"}}` 只对这一个 Codex 进程信任 worker 的文件夹后，这条消息消失。（`-c projects."<文件夹>".trust_level=...` 不行：引号会成为名字的一部分。）
  - 用 `codex sandbox`（不用模型）确认：在 `workspace-write` 沙箱里，命令**不能修改、增加或改名** `.codex/rules` 里的文件，也不能写 `.git`；普通文件可以写。
  - 用 `codex execpolicy check` 离线确认规则：`sh`、`python3`、`git status` → 询问；`git push`、`curl`、`rm -rf` → 拒绝；`cat`、`ls`、删除单个文件 → 没有规则，由 thread 的策略决定。
- **你的选择（2026-12-04）：thread 用 `untrusted`，再加规则。** 现在的做法：
  - 启动设置是 `on-request`（Codex 接受）；`thread/start` 要求 `untrusted`，也就是原来的 M3 做法。
  - 启动前，bridge 在 worker 的文件夹写 `.codex/rules/c3code.rules`：`sh`、`bash`、`zsh`、`python`、`python3`、`node`、`npm`、`npx`、`pnpm`、`make`、`git` 运行前**询问**；`sudo`、`curl`、`wget`、`ssh`、`scp`、`git push`、`rm -rf` **拒绝**。即使以后 Codex 不再按 `untrusted` 做，这些命令仍会询问或被拒绝。同一文件夹的 `.gitignore` 让规则文件不算 worker 的改动，也不会被 `git add`。
  - 只对这个 Codex 进程信任 worker 的文件夹：共用 `~/.codex` 时用 `-c`，不写你的 config.toml；自己的登录文件夹时写进 C3Code 自己的 config.toml。信任也会让这个文件夹自己的 `.codex/config.toml` 生效，但 `-c` 设置优先，hooks 仍然关闭。仓库自带的其他规则文件可能让命令不询问就运行，所以 bridge 会记录它们，T0 把它们算作不通过。
  - Codex 的日志设为 `warn,codex_core::exec_policy=debug`，bridge 记录 Codex 从哪些文件夹读了规则、有没有关掉规则。**T0 的「设置」检查现在要求**：启动设置 `on-request`，thread 报告 `untrusted`，C3Code 的规则已读入且没有被关掉，文件夹里没有别的规则文件。
  - **`--check-only` 新增 Codex 设置检查**（T0、T1 用 Codex 时，T2 每次）：用 worker 的设置在空的临时文件夹启动 Codex 并开一个 thread（没有登录，不开始一轮，网络被挡住），确认 Codex 接受设置、thread 是 `untrusted`、规则已读入且没被关掉，然后删除临时文件夹。6 个计划中的运行都通过。
  - 假 Codex 现在像真的一样：启动设置是 `untrusted` 就退出；文件夹没被信任时关掉规则。新增假模式 `fake-rules-ignored`、`fake-rules-untrusted`。
- **还不能确定的（要靠 T1 的真实运行）**：thread 里的 `untrusted` 是否真的让 Codex 每条命令都询问，以及文件修改是否询问。T1 的 Codex 检查保持原来的要求；如果 Codex 不询问，T1 会不通过并显示出来。用 `bash -lc "…"` 包起来的命令，离线检查时规则匹配不到；真实运行中 Codex 可能会拆开看，也要 T1 确认。
- **检查结果**：Node 26.13.1 上 7 项检查全部通过，299 个测试通过，1 个跳过；新增 7 个测试；反向检查 120 项（新增 9 项：两种登录方式下的启动设置、thread 的 `untrusted`、写规则、两种方式的信任、`.gitignore`、T0 和 `--check-only` 发现规则被关掉），新增的都已发现。
