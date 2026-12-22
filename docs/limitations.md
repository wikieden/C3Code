# C3Code v0.1 的限制

> 2026-12-08（M8）按 M6、M7 和 M8 真实运行后的行为核对过，登录部分按 M8 第 6 节的决定更新；2026-12-21 按 O8 的真实运行更新（[O8-REPORT.md](../O8-REPORT.md)）。安装和登录见 [install.md](install.md)。依据：[ui-design.md](../ui-design.md) 4.2、4.3、4.3.1，[v0.1-plan.md](../v0.1-plan.md) 第 9 节第 6 项、第 11 节，[M4 报告](../work/m1-collab/results/M4-REPORT.md)。

使用前请读完这一页。这些是 v0.1 **做不到**或**不保证**的事。

## 「已停止」和「已中断」

- **已停止**：你或限制规则停止了团队，C3Code 检查后没有找到仍在运行的进程。
- **已中断**：任务没有完成，C3Code 检查后没有找到仍在运行的进程；不会自动重试。
- 这两种状态都**不保证所有进程都已经退出**：C3Code 只能找到它能识别的进程。agent 启动的、已经脱离的后台程序可能找不到。找到仍在运行的进程、找到不能确定属于谁的进程、或者无法检查时，C3Code 不会继续、合并或保存，会请你处理。

## 连续工作时间（默认 30 分钟）

每个 agent（包括主 agent）连续工作满 30 分钟（默认），C3Code 就停止它，并问你要不要继续。它的改动和消息都保留，团队里的其他 agent 不受影响。

- **按一轮计时**：这一轮结束，时间就从头算。等你审批、回答终端里的问题或信任提示的时间不算；Mac 睡眠的时间也不算。每 5 秒检查一次，所以会晚几秒。
- **停止的是它的进程，不是只打断这一轮**。点「让它继续」后它开一个**新会话**：C3Code 告诉它任务和团队的状态，它不记得之前的对话，时间从头算。
- 已经交了结果才到时间的 agent，直接算完成，不问你。
- server 重启后接着算。server 停着时，终端里还在运行的 agent 也算在工作。但**重启之前的睡眠时间会算进去**，所以这时可能停早了。
- **终端里的 agent 靠 hook 和它自己的状态报告计时**。两样都没有时，C3Code 不知道它在不在工作，**不计时，也不会停它**。在终端里按 Esc 打断后，如果程序没有报告，C3Code 会以为它还在工作，继续计时。
- 它自带的子 agent 不单独计时。
- 可以在配置里用 `workLimitMinutes` 改（1 到 1440 分钟），见 [install.md](install.md)。不能关掉，因为 C3Code 不限制费用。

## 对话里的 Claude 和直接用 Claude Code 的区别

做任务和审阅的 Claude 用 Claude Code 自己的系统提示，再加上 C3Code 的说明和项目的规则文件。区别有：

- **规则文件由 C3Code 读**：`CLAUDE.md` 和 `.claude/CLAUDE.md`（两个都没有时读 `AGENTS.md`，和 Claude Code 一样）、`.claude/rules/`，以及它们用 `@路径` 引用的文件。只读 worktree 里有的文件，所以没有提交的规则（比如 `CLAUDE.local.md`）读不到。指向项目外的引用和链接不读。全部加起来超过 20 万字符时会截断，并告诉 agent。
- **不加载项目的 `.claude/settings.json`**，因为里面可以有会运行命令的 hook 和自动允许的规则。
- **不用你自己的 skill、MCP server 和 `~/.claude/CLAUDE.md`**，也不写 Claude Code 的自动记忆。
- **做任务的 Claude 可以联网查资料**（WebSearch、WebFetch），每次都先问你，审批卡上有网址或搜索词。你批准后，这些内容会离开你的电脑。审阅的 Claude 不能联网。
- **主 agent 还读不到项目**，也没有这些规则。
- 它没有调用次数和费用上限（v0.1.1 和以前每轮最多 10 次模型调用，每个会话最多约 0.5 美元），只有上面的连续工作时间上限。

终端里的 Claude 会用你自己的设置。

## 对话里显示的 agent 的话

- 对话里的 agent 每说完一段，C3Code 就保存并显示这一段，不是逐字出现。终端里的 agent 说的话只在终端里。
- 只有它说的话，没有思考过程和命令输出。单段超过 2 万字会截断并注明。
- 现在按纯文本显示，不排版 Markdown。
- 保存前会去掉这次启动的密钥和常见格式的 API key。其他内容照原样保存在 C3Code 的数据库里。
- 停止团队时，它还没说完的那一段不保存。

## agent 能读到什么

- **agent 能读到你登录 shell 的环境变量，包括其他服务的密钥。** C3Code 不按名字过滤（和 Orca、T3 Code 一样），只去掉决定登录方式和服务的变量（如 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`CODEX_HOME`、`DEEPSEEK_API_KEY`），由 C3Code 每次启动时自己设置。不想让某个 agent 读到的变量，可以在配置的 `providerEnv` 里对这个 agent 设为 `null`（v0.1 没有界面上的设置）。
- dsh 的 `DEEPSEEK_API_KEY` 由 server 启动时从自己的环境读一次，只交给 dsh。
- **Codex 能读你电脑上的文件**，不只是项目里的。
- agent 发出的内容（代码、命令输出、你的消息）会发给各自的模型厂商：Claude 到 Anthropic，Codex 到 OpenAI，dsh 到 DeepSeek。

## 登录和平台

- **Claude 默认用 API key**（M8 第 6 节，你的决定，2026-12-08），也可以用订阅登录。API key 由 server 从启动它的 shell 读一次，只交给 Claude 的 bridge；Claude Code 每次启动用一个新的空文件夹，不读你的 `~/.claude`。M8 的 6 次真实运行用的是订阅登录；API key 的路径用模拟的 CLI 测试过，真实运行见 M8-REPORT。Codex 用你 `~/.codex` 里的登录。
- **Codex 会在 `~/.codex` 里留下 SQLite 的锁文件**（`*.sqlite-shm`、`*.sqlite-wal`）。Codex 0.174 启动时会打开它自己的数据库，即使 C3Code 关掉了 memories。数据库本身不变。这是共享登录下 Codex 自己的行为。
- **只在 macOS 上测试过。** 检查 agent 进程的办法只在 macOS 上实现；别的系统上 C3Code 无法检查，就不会继续、合并或保存。
- 从源码运行（`pnpm c3code init`，见 install.md），没有安装包。

## worktree 不是沙箱

- 每个执行 agent 在 C3Code 建的 worktree 里工作，但 **worktree 不能阻止 agent 读写其他地方**。agent 改文件、运行命令前要你批准（ACP agent 见下）。
- 所有 worktree 共用你仓库的 `.git`：agent 经过你批准的 `git` 命令可以改你的分支或仓库配置，C3Code 只能在合并和保存前发现并告诉你。
- agent 自己运行的 `git` 会照常运行仓库里的 hook 和过滤器。C3Code 自己的 Git 操作不运行它们。
- worktree 里**不运行安装脚本，也不复制 `.env` 这类被忽略的文件**，所以有些项目在 worktree 里不能直接运行或测试。agent 可以请求运行安装命令，由你单独批准。

## ACP agent（dsh）是 `cooperative`

- C3Code 只看得到 dsh **自己发出的**审批请求。没有对应审批的改动，会在合并前列出来，由你确认。
- 只有加载了 C3Code 的插件，dsh 才会在每条命令和写入前请求审批；没有插件时 C3Code 不启动 dsh。
- **dsh 的沙箱不限制网络。**
- C3Code 重启后，dsh **不能接着原来的会话**，只能开新会话。
- v0.1 里 dsh 只能做执行 agent，不能做主 agent 或审阅 agent。

## 审阅 agent

- 审阅 agent 只能读合并结果，**不能运行测试**。它的意见只是读代码得出的。
- Claude 做审阅时用 Claude Code 的 plan 模式；它想运行的命令都被 C3Code 拒绝。
- Codex 做审阅时可以用 shell 读文件（M8 发现 10，你的决定）：只读沙箱、没有网络、不继承环境变量。Codex 对每个命令都先问；Codex 标为只读的（如 `cat`、`ls`、`rg`）由 C3Code 的 bridge 直接允许并记下来，其他命令 C3Code 一律拒绝。和 Claude 的读文件工具一样，**只读的命令也能读到审阅文件夹外面的文件**。

## 终端里的 agent（O3–O5，默认对话）

在配置的 `terminal.programs` 里给某个 provider 指定程序后（O5-3 之前叫 `terminal.workers`，旧名字仍然认），这个 provider 的 agent **可以**在 ptyd 的终端里运行它自己的命令行程序（`claude` 或 `codex`），在面板的「终端」标签里看得到、可以直接输入。每个 agent 启动前由你选对话还是终端，**默认是对话**：主 agent 在新建团队时选，执行 agent 和审阅 agent 在确认计划时选；选了终端，界面上会提示下面这些。运行中不能切换。dsh 只能在对话里。选了终端后：

- **默认是完全访问**：Claude 用 `--permission-mode bypassPermissions`，Codex 用 `--dangerously-bypass-approvals-and-sandbox`。**agent 写文件、运行命令前不再问你**，也能改它的 worktree 以外的文件。worktree、合并前的范围检查、diff 审阅和保存到新分支仍然有效。配置 `terminal.access: "ask"` 时改用程序自己的询问模式（Claude `--permission-mode manual`，Codex `--ask-for-approval on-request --sandbox workspace-write`），程序会问你：装好 hook 后在 C3Code 里出审批卡片，没装好时只在终端里问。清单里的命令在每种模式下都要你批准（见下）。Codex 的 on-request 由模型决定哪些命令要问，不是每条都问；它的沙箱仍只让它写自己的 worktree。
- **中间档是自动审批**：配置 `terminal.access: "auto"`。由程序自带的审阅模型代替你决定能不能做，多数操作不问你。清单里的命令照样要你批准，你批准后不再交给审阅模型。两家不一样：
  - **Claude** 用 `--permission-mode auto`。按它的文档，连续拦下 3 次或一共拦下 20 次后，会改为问你，这时出审批卡片。你的 Claude 用不了自动模式时（例如模型不支持，或管理员关掉了），它自己退回询问模式，会问得更多。
  - **Codex** 用 `--ask-for-approval on-request --sandbox workspace-write` 加 `approvals_reviewer="auto_review"`：在自己的 worktree 里照常做，要出沙箱时由它的审阅模型决定。**被拒绝的操作不会来问你**，Codex 只把原因告诉 agent；连续拒绝 3 次，它会中断这一轮。
  - **审阅模型可能判断错**，放行不该放行的，所以这不是安全边界。C3Code 没有给 Claude 开沙箱，放行后能改 worktree 以外的文件。
  - 信任文件夹的问题照样要你回答。单位统一管理的 Codex 可能规定某些命令必须由人批准，这时它只在「终端」里问，C3Code 不会提醒你。
  - **真实运行过一次**（Claude Code 2.1.353 执行和审阅，Codex 0.174.0 主导）：没有出现普通审批，守护命令照样拦住了。**Codex 的自动审阅还没有真实碰到过**，按 Codex 0.174.0 的源码写，用假的命令行程序测过；Claude 连续拦下后改为问你，也只用假的程序测过。
- **任务文字在进程列表里看得到**：第一条消息作为命令行参数交给程序，本机能运行 `ps` 的用户和程序都能读到。不要在任务里写密钥。太长的任务（超过 10 万字符）不启动，会写明原因。
- **用你自己的登录**：程序读你的 `~/.claude` 或 `~/.codex`（或 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`），C3Code 不传 API key，并从它的环境里去掉 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY` 等登录变量。用订阅时消耗订阅额度。
- **「信任这个文件夹吗？」由你在终端里回答。** Claude 第一次在某个 worktree 里启动时会问，C3Code 不替你写 `~/.claude.json`。Codex 只对这一次运行用 `-c projects=...` 信任它的 worktree，不改你的配置。真实运行过（Claude Code 2.1.337 和 2.1.353）：选「Yes」后第一条任务还在，照常执行；默认选中的是「No, exit」，没有回答之前任务不会开始。
- **第一次用完全访问时，Claude 还会再显示一次警告**，默认也是「No, exit」。你接受后，Claude 自己在 `~/.claude/settings.json` 里写入 `skipDangerousModePermissionPrompt`，以后在任何项目里都不再显示；删掉这一行就会恢复。Codex 没有这个警告，直接以完全访问开始。
- **程序会加载你自己的设置**，包括你装的 MCP server 和插件（真实运行时 Codex 启动了你的 MCP server），完全访问下它们也能用。程序运行时会更新自己在 `~/.claude`、`~/.codex` 里的历史、缓存和状态文件。
- **ask 模式下，选「Yes, and switch to accept edits」后，Claude 在这次会话里改文件就不再问。** 想每次都问，就选单独的「Yes」。Codex 的 ask 模式在终端里只真实运行过主 agent（O8 第 1 次），没有做过执行 agent。
- **主 agent 和审阅 agent 也可以在终端里运行**（O5-3）。主 agent 在一个空文件夹里，审阅 agent 在合并后的结果里，和对话里一样；它们用 `c3code` 命令做对话里 MCP 工具做的事（主 agent：`plan`、`assign`、`answer`、`ask-user`、`start-review`、`rework`、`resolve`；审阅 agent：`submit-review`；计划和审阅用 JSON），规则相同。不同的是：**对话里的主 agent 只有 C3Code 的工具，终端里的主 agent 有它命令行程序的全部能力**；完全访问下它能运行命令、改文件，ask 模式下它先问你。**终端里的审阅 agent 不是只读的**：完全访问下它能改合并结果里的文件，Codex 的 ask 模式下它不问就能写这个文件夹；审阅后 C3Code 会检查，文件变了这次审阅就作废（M6）。
- **C3Code 不解析终端 agent 的输出**，只知道它的状态，和它用 `c3code` 命令交来的东西（O5）：`c3code submit` 交结果，`c3code ask` 问主 agent，`c3code check` 看自己的任务，`c3code guide` 看用法。第一条任务里写明了用法。命令和对话里 agent 的 MCP 工具走同一套规则：身份只看这次启动的凭证，**只能在 C3Code 开始的一轮里用**（你直接在终端里对它说话的那一轮不算，它交的结果会被拒绝，改用 C3Code 给它发消息）。程序退出时，C3Code 记为已中断。
- **`c3code` 命令通过文件和 C3Code 通信，不走网络**：每次启动在 `<数据目录>/calls/<启动编号>/` 有一个只有你能读的目录，里面是这次启动的凭证（C3Code 只存它的哈希）、请求和回答；启动结束时删除。server 没在运行时，请求留在目录里，下次 server 启动时处理，命令会说明不要再发一次。完全访问下，agent 能读到其他启动的目录，和它能读你的其他文件一样。
- **ask 模式和自动审批下为 `c3code` 多放开的两处**（ask 模式的是你同意的，自动审批照用）：Claude 这次运行用 `--allowedTools "Bash(c3code)" "Bash(c3code *)"`，只有这个命令不再问你，其他命令照常问，不改你的设置文件；Codex 这次运行用 `--add-dir`，沙箱多允许写这次启动的那个目录，其他目录照样不能写（Codex 的沙箱连本机的 server 也连不上，所以用文件）。
- **终端里的 Codex 关掉了 shell 快照**（O8 第 1 次真实运行后，你同意的；对话方式一直是关的）：Codex 默认把登录 shell 的整个环境，包括里面的密钥，写到 `~/.codex/shell_snapshots` 的文件里。C3Code 启动 Codex 时加 `-c features.shell_snapshot=false`，只影响这次启动，不改你的 Codex 设置。Codex 运行命令时可能用不了你在 shell 里定义的别名和函数。你自己启动的 Codex 不受影响，以前留下的快照 C3Code 不删。
- **第一条任务之后，C3Code 不再把消息原文打进终端**（O5-2，同 Orca）：只打一行「You have N new messages from C3Code (…). Run c3code check…」，agent 用 `c3code check` 读原文，读过的标为已读，不会再为它们提醒。同一批消息只提醒一次。agent 不运行 `c3code check` 时，它看不到消息的内容，消息留在信箱里，不会丢。
- **只记录的消息不打断谁**（O5-2）：执行 agent 用 `c3code progress` 报告进度，只记录给主 agent，不为它开始新的一轮，随下一条要处理的消息一起送到。现在只有进度是「只记录」，其他消息都要处理。
- **审阅意见可以带文件和行号**（O5-2）：主 agent 把任务退回时，执行 agent 只收到它自己范围内的文件上的意见。
- **agent 停下来却没交结果、也没在等回答时，C3Code 提醒它一次**；它再这样停下，就告诉主 agent，界面上显示「停下了，但没有交结果」，之后不再提醒。重做（rework）后重新计算。只对终端里的执行 agent 这样做。
- **状态要靠全局 hook**（O4，`pnpm c3code hooks install` 或在界面左下角安装，改哪些文件、怎样卸载见 [install.md](install.md) 第 6 节）。界面总是写明状态来自哪里：它的 hook、终端里的状态报告（OSC 7501），还是你自己。只有 hook 和你能结束一轮、让 C3Code 把下一条消息打进终端；终端里的状态报告只用来显示。
- **没有 hook 时，每条消息都要你说一声。** 界面会写明原因。它在等输入、输入框也是空的时候，按「它在等输入，输入框是空的」，C3Code 才发一次。**按之前请先看终端**：如果这时开着一个问题，C3Code 打进去的内容可能会回答它。
- **C3Code 不在这些时候打字**：它在工作、终端里有问题等你回答、输入框里有你输入过的内容。
- **server 正在输入消息时被强行结束**：重启后等 5 秒，agent 仍然空闲、输入框里没有你的文字，C3Code 就补按一次 Enter。还是没有反应时，这一轮标为失败，消息标为「不确定是否送达」，由你决定要不要重发。正常停止 server 时，它会先把这条消息输完。
- **「输入框里有内容」是按你按过的键判断的，不读屏幕**，宁可多等：例如输入后又自己删光，或在菜单里选了一项之后，C3Code 会一直等到你发送下一条，或者按「输入框是空的」。反过来，程序自己放进输入框的内容（例如 Claude 按 Esc 打断后放回去的那条消息），C3Code 看不到。
- **你在终端里打断它（Esc）后，C3Code 先不发消息**，直到你在终端里接着对它说，或者按「让它继续」。
- **审批卡片**（O6，ask 模式，以及自动审批下 Claude 还要问你的时候，要装好 hook）：程序问你能不能做一个操作时，C3Code 里出一张卡片，批准只对这一次有效；拒绝时写的说明会直接交给它。两家不一样：
  - **Claude 同时在终端里问**，先回答的算数；你在终端里回答后，卡片会消失。
  - **Codex 先等 C3Code**，终端里只显示正在运行 hook；想在终端里回答，按卡片上的「改到终端里回答」，它才在终端里问。
  - **从不自动批准**。没人回答时它一直等，最多 24 小时；之后，或者 server 停了 20 秒以上，问题就留给终端。server 重启得及时，卡片还在。
  - Claude 让你做选择的问题（AskUserQuestion）和确认计划（ExitPlanMode）没有卡片，只在终端里回答，界面会提醒你。
  - 终端里的审阅 agent 要做的操作也出卡片；对话里的审阅 agent 仍然是自动拒绝。
- **需要批准的命令（守护命令，O6，要装好 hook）**：清单里的命令不管什么权限模式，包括完全访问和自动审批，都要你在卡片上批准才运行，Claude 和 Codex 都一样。默认清单：推送到 `main` 或 `master`、强制推送、`terraform apply`、`terraform destroy`；在配置的 `terminal.guarded` 里可以换成你自己的（见 [install.md](install.md) 第 6 节）。
  - **它的卡片和普通审批卡片不一样**：红色边框，标题写明「守护命令」，「拒绝」在前；批准要先按「批准…」，看过命令后再按「确认运行」，免得连着批准时顺手点掉。
  - **这不是安全边界，只防失手。** 只认得直接写出来的命令（`sh -c "…"`、`$(…)`、`sudo` 后面的也认）。写进脚本再运行、用别名或 git 别名、运行时才拼出来的命令，用 MCP 工具、`gh` 或网页做同样的事，都认不出来。要真正拦住，请在远端设分支保护，不要把生产环境的权限给 agent。
  - **没有写明推送到哪里的 `git push` 也会问**，因为 C3Code 不去查它会推到哪个分支。
  - **server 没在运行时**，像清单里的命令先等 20 秒，还没有 server 就拒绝。这时的判断比较粗，可能连只是提到这些词的命令也拒绝，例如 `echo "git push"`。等了 24 小时没人回答，也是拒绝。
  - 对话里的 agent 不用这个清单：它们的命令本来就按对话的规则审批。
  - **没有装好 hook、hook 被改过或被关掉时，既没有卡片，也拦不住**；面板的「进程」里会写明。升级前装的 hook 也算「被改过」，要重新安装。
  - Claude 在后台另开的任务（它自己的后台会话）不归这次启动管，拦不住。
  - O8 的真实运行里，询问、自动审批和完全访问三种权限下，`sh scripts/publish.sh` 都被拦住，等卡片上的回答（Claude Code 2.1.353 和 Codex 0.174.0）。那几次的「拒绝」是测试脚本按的，真人在卡片上按「拒绝」只有页面测试。
- 程序自己自动批准的操作不会提醒你：问题开着满 3 秒，才显示「等你处理」。
- **Claude 还有后台任务时报告「做完」，C3Code 也按做完处理**，这时可能会打进下一条消息。它还没交结果时，会先收到一次提醒（见上）。
- **hook 的内容**：Claude 和 Codex 交给 hook 的数据里有提示词、命令和输出。C3Code 只用其中的事件、会话编号和工具名，不存其他内容。例外是要你批准的操作（O6）：卡片上显示的命令（最多 4000 个字符）、文件名、工作目录和它写的原因会和对话里的审批一样存下来；要写进文件的内容不存。server 没在运行时，这些数据先原样留在 `<数据目录>/hooks/`（只有你能读），server 启动后读取并删除；agent 结束时，它的文件都会删掉。
- 终端 agent 自己再启动的 `claude` 或 `codex`，它们的报告不算在这个 agent 上。
- Codex 在同一个进程里还会运行它自己的 agent（例如在 `~/.codex/memories` 里的记忆整理），也会运行你装的 hook。写明在别的目录里的报告不算在这个 agent 上。如果 Codex 自己的某个 agent 也在这个 worktree 里工作，又没有标明自己是子 agent，C3Code 分不出来。
- 回答 Claude 的信任问题后，它的 hook 会马上报告一次「空闲」，那时它还没开始干活。界面上会短暂显示「空闲」；回合没有因此结束，消息照样在等。
- 程序问终端的颜色（OSC 10/11）、版本（XTVERSION）和 kitty 键盘协议时没有回答，程序会用它的默认值。光标位置、设备属性等常见询问由 ptyd 回答，页面不回答。
- server 重启后，仍在运行的终端 agent 继续运行，C3Code 接着看它（O8 第 2 次真实确认过：3 个 agent 都在终端里时重启，一个都没丢）；团队里其他 agent（例如对话里的主 agent）随 server 结束时，团队仍然变为已中断，由你决定。ptyd 停止时，终端里的程序都会结束，C3Code 记为已中断，**不自动重新启动**。

## 真实运行里看到的 agent 行为（O8）

这些是 agent 自己的行为，C3Code 改不了，只能发现或提醒。每种组合只真实跑通过一次，不能说明它们多常出现。

- **执行 agent 会忘掉早先的返工要求**：第 1 次返工删掉的文件，它在后来的返工里又写了回来。C3Code 每次交付都检查范围，照样会发现；返工用完后，由你在合并时决定要不要。2026-12-22 起，再次返工和审阅时会带上你之前的返工说明和回答，还没有用真实 agent 试过。
- **对话方式下，Codex 的询问模式沙箱不让 zsh 建 here-document 的临时文件**（`cat > 文件 <<'EOF'` 会失败），执行 agent 会改用编辑文件的方式。
- **较弱的模型更容易走偏**：主 agent 的冲突方案没有给出确定的值，或者执行 agent 没等回答就交结果。C3Code 要求方案给出确定的结果，交结果时文件里还有冲突标记就当场退回（每次启动最多两次），回答送到之前不收结果（后一样只在模拟测试里碰到过）。
- **终端里的 Claude 有时用它自己的提问功能**（AskUserQuestion）问你，不用 `c3code ask`。这种问题没有卡片，要在终端里回答。
- **终端方式用各 CLI 自己设置的模型**，C3Code 不能指定。对话方式的模型在配置里指定。

## 没有实际测试的部分

- **中文拼音输入法没有实际测试**（你的决定「dont test chinese」）；只有自动测试覆盖了输入法组字时按回车不发送。
- **屏幕阅读器只检查了读屏区域的内容，没有听 VoiceOver 实际读出来的声音。**
- **只有模拟测试**：桌面 app 的退出和重新打开（O7）；server 正在把消息打进终端时被强行结束；真人在守护命令卡片上按「拒绝」（只有页面测试）。
- **真实运行里没有出现过**：Codex 的自动审阅拒绝操作、Claude 的自动模式改为问你。

## 桌面 app

- **没有签名和公证**，只做了 ad hoc 签名，用来在你自己的 Mac 上运行；要发给别人，需要 Apple Developer ID 签名和公证（以后的版本）。
- app 里**没有 C3Code 的代码**，它运行生成它的那个 C3Code 目录。目录移动或删除后要重新生成；更新 C3Code（`git pull`）后，app 下次启动 server 时就用新代码。这样做是因为把 server 打包进 app 也会分发 Claude Agent SDK，要等 Anthropic 的答复（M8 第 6 节第 5 项）。
- 图标还是 Electron 的默认图标；没有自动更新。
- **退出时选「让它们继续」后**（O7）：
  - server 在后台运行，**没有窗口或图标提醒你**，agent 继续用你的额度。要停止，重新打开 app 再退出并选「停止它们」。
  - 它用的还是启动时的代码和配置。更新了 C3Code 或改了 `config.json`，要先停止它，再打开 app 才生效。
  - 注销或重启 Mac 时它也会结束，团队变为「已中断」。
- 退出时 app 停止自己的 server，也停止所有终端，所以**已经结束的终端的输出**重新打开后看不到了；「让它们继续」时还在。
- server 太忙、没有按时回答时，app 不知道有几个 agent 在运行，会照样问你，不会自己停止。
- 只在 macOS 上做了，也只在 macOS 上测试过。

## 费用

- **v0.1 不能限制费用**，只限制 agent 数量（主 agent 之外最多 3 个）、委派层数（1 层）、返工次数（2 次）和每个 agent 的连续工作时间（默认 30 分钟）。
- **C3Code 不显示 token 数或费用。** Claude 用 API key 时按 Anthropic API 的 token 计费，dsh 按 DeepSeek API 的 token 计费；用量请看 Claude Console 和 DeepSeek 开放平台。用订阅时消耗的是订阅额度。

## 结果

- 结果始终是「**未验证**」：v0.1 的审阅只是另一个 agent 的意见，C3Code 没有独立运行测试。agent 说「测试通过」时，界面写成「测试 agent 表示已通过」。
- C3Code 只把结果保存到**新的本地分支**，不改你当前的分支和未提交的改动，**不推送**。
