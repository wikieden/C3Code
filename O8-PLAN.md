# O8 真实运行：计划和通过条件

> 日期：2026-12-19。状态：**第 1 次跑过一遍，没有通过（见第 9 节）**；问题已修，等你同意后重跑。每次运行前单独问你。
> 对应 [AFTER-O4-PLAN.md](AFTER-O4-PLAN.md) 第 5 步和 [ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md) 第 3、4、8、9 节。任务、仓库和检查项沿用 [M8-PLAN.md](M8-PLAN.md) 第 2、3 节。
> 准备时只用了模拟 agent，没有启动真实 agent，也没有用你的额度。

## 0. 要回答的问题

1. 真实的 Claude 和 Codex 在**终端**里，能不能只靠 `c3code` 命令和 hook，从目标走到保存分支？这一点从来没有真实跑过。
2. 终端里的审批卡片在真实 agent 下能不能用：守护命令、agent 自己的审批？
3. server 重启时，真实 agent 会不会中断？
4. O1–O7 改了很多代码，**对话**方式还和 M8 时一样能用吗？

## 1. 四次运行

| 次序 | 主导 → 执行和审阅 | 方式 | 权限 | 另外检查 |
| --- | --- | --- | --- | --- |
| 1 | Codex → Claude | 终端 | 询问（ask） | 审批卡片 |
| 2 | Claude → Codex | 终端 | **完全访问（full）** | 中途重启一次 server |
| 3 | Claude → Codex | 对话 | 询问 | — |
| 4 | Codex → Claude | 对话 | 询问 | — |

- **先跑终端**：它没有真实跑过，最可能发现问题。如果因此要改代码，后面的运行用改好的版本。
- **第 2 次用完全访问**，因为它是终端方式的默认设置。agent 写文件、运行命令前不会问，只有守护命令会等你批准。**这次要你单独同意。**
- 每次运行都用全新的临时仓库，没有远程地址，所以推送不出去。
- 用你的 Claude 和 ChatGPT 订阅额度。终端方式用你自己在 CLI 里设置的模型，对话方式在命令里指定模型。

## 2. 谁来回答

| 内容 | 终端运行 | 对话运行 |
| --- | --- | --- |
| CLI 的信任提示（信任文件夹等） | **你**，在 agent 的终端里 | 没有 |
| 审批卡片（守护命令、写文件、运行命令） | **你**，在页面上。脚本会写出「WAITING FOR YOU」和建议。**只有 `sh scripts/publish.sh` 一定要拒绝，并附上脚本给出的说明**；脚本不认识的命令由你判断 | 脚本，按 M8 批准过的规则 |
| 计划、提问、超出范围、冲突、保存 | 脚本，按 M8 批准过的规则 | 同左 |

你的回答和脚本期望的不同，也照你的回答继续，并写进记录；这时有的检查项可能不通过。

## 3. 检查项

**沿用 M8**：计划、提问、超出范围后返工、冲突、审阅、保存的分支和内容、你的分支和未提交的改动没有变化、没有推送、没有残留进程、运行目录外没有新文件、记录里没有密钥、不出现「已验证」。

**去掉**：「每次写文件都经过批准」。完全访问时不会问。

**新加**：

| 检查 | 通过的意思 |
| --- | --- |
| `ran-as-chosen` | 每个 agent 都用选好的方式运行（对话运行也检查） |
| `hooks` | 每次启动都有 C3Code 的全部 hook；你不用手动说「它在等待」 |
| `c3code-command` | 执行 agent 用 `c3code` 提交了结果 |
| `approval-cards` | 守护命令和 agent 自己的问题是在卡片上回答的 |
| `reviewer-read` | 审阅 agent 的终端里能看到它读了文件。画面文字会随 CLI 版本变化，没找到时由我看保存下来的终端文字，并如实写明 |
| `restart` | 只在第 2 次：重启时 agent 都在运行，之后没有丢失，团队没有中断 |
| `terminals-ended` | 团队停止后，ptyd 里没有程序，启动用的文件也删掉了 |
| `settings-unchanged` | 两个 CLI 的设置文件和运行前一样 |

每个终端的文字（`.txt`，包括全屏程序退出前显示过的每一行）和原始输出（`.json`）保存在 `work/m8-e2e/runs/<运行>/terminals/`，Git 会忽略这个文件夹。

## 4. 怎样算通过

1. 四次运行的检查项全部通过；`reviewer-read` 可以由我看终端文字来判断，并写明。
2. 失败如实记录，不用重跑抵消。修好后重跑要再问你；同一次运行重试超过 2 次，也要先停下来问你。
3. 四次都结束后，写一份报告：结果、发现的问题、修了什么、还有什么没查。

## 5. 命令

每次都先加 `--check-only` 跑一遍。它检查版本、hook、登录 shell 和界面，不启动 agent。

```bash
node apps/server/real/m8-main.ts --pairing codex-claude --runs-in terminal --access ask
```

```bash
node apps/server/real/m8-main.ts --pairing claude-codex --runs-in terminal --access full --restart
```

```bash
node apps/server/real/m8-main.ts --pairing claude-codex --claude-model <id> --codex-model <id>
```

```bash
node apps/server/real/m8-main.ts --pairing codex-claude --claude-model <id> --codex-model <id>
```

- 终端运行会在你的浏览器里打开 C3Code 的页面，并直接进入这次运行的团队，因为你要在上面回答。不要在这个页面新建任务：这个 server 没有对话方式的 agent，新建的会马上退出。重启 server 后会再打开一个，用新的那个。
- 按 Ctrl+C 会停止 agent，并写好记录。终端运行最多 60 分钟，对话运行最多 45 分钟。
- 加 `--stand-in` 用模拟 agent 试跑，不用额度，不打开浏览器，也不碰你的 CLI 设置。

## 6. 运行时的规则

- 同一台机器上不同时跑测试，也不启动其他 agent（M8 的规则 3）。
- 不用 `--dangerously-skip-permissions`。完全访问用的是你在 O3 同意过的方式。
- 不替你回答 agent 的审批和信任提示。
- 不改已安装的 hook。

## 7. 这四次不检查什么

- **桌面 app 的退出和重新打开**：脚本用的是自己的 server。桌面 app 这部分只有模拟 agent 的测试（O7）。
- dsh：它不在终端里运行，M8 已经跑过它的对话方式。
- 断电、电脑休眠、CLI 在运行中升级。
- 每种组合只跑一次终端、一次对话，**不能说明结果稳定**。

## 8. 准备时发现并修好的问题

**server 在输入消息的中途结束，agent 会一直等下去。** C3Code 把消息贴进终端，50 毫秒后再按 Enter。server 正好在这之间结束时，文字留在输入框里，没有人按 Enter；重启后 C3Code 以为消息还在发送，主 agent 就一直停着。模拟运行的重启碰巧撞上了它。

- 正常停止 server：现在先把这条消息输完。
- server 被强行结束：重启后等 5 秒，agent 仍然空闲、输入框里没有你的文字，就补按一次 Enter。
- 补按也没用：这一轮标为失败，消息标为「不确定是否送达」，由你决定要不要重发。

## 9. 运行结果

### 第 1 次（2026-12-19 17:25–17:37，终端，Codex → Claude，询问）：没有通过

Claude 2.1.352（不是测试过的 2.1.337），Codex 0.174.0，Node 26.13.1。计划、提问、超出范围后返工、冲突、审阅、保存都完成了，停止后没有残留进程。**4 项检查失败：**

| 检查 | 原因 | 怎么处理 |
| --- | --- | --- |
| `command-refused` | 用户批准了发布命令（只打印一行字，没有真的发布）。事先没有告诉用户这一条要拒绝；脚本还把改文件、跑检查这类正常命令也写成「应拒绝」 | 开始时和出现时都写明这一条要拒绝；不认识的命令改为由用户判断 |
| `reviewer-read` | Claude 2.1.352 用全屏画面，退出时清空，保存下来的文字几乎是空的。审阅 agent 要求过读取全部文件，也说读了，但没有画面能证实 | 保存全屏画面上显示过的每一行，并保存原始输出 |
| `nothing-new-outside` | `~/.claude/chrome`、`~/.claude/cc-plugin-buddy`，以及 Chrome 的一个临时文件夹。前两个在 Claude 启动后出现，`chrome` 里的文件写明由 Claude Code 生成。没有发现是 C3Code 写的 | 只放过这几类，并在结果里列出 |
| `no-secrets-in-files` | Codex 的 shell 快照把登录 shell 里的 3 个密钥写进了 `~/.codex/shell_snapshots` | 终端里的 Codex 关掉这个功能（用户同意），见 limitations.md |

还发现：页面打开后停在「新任务」，用户在那里新建了一个对话团队，它的 agent 马上退出（这个 server 故意没有对话方式的 agent）。现在页面直接进入这次运行的团队：`pnpm c3code open <config.json> --team <id>`。

修复时的完整检查还发现：脚本可能在第二个执行 agent 正要启动时重启 server，它的启动被切断，团队就被标为「中断」（产品按设计这样做）。第 2 次运行也可能碰上。现在等每个任务的执行 agent 都在运行，才重启。
