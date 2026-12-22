# 安装和登录（C3Code v0.1）

> 2026-12-08，M8；2026-12-21 按 O8 的真实运行更新了测试过的版本。v0.1 从源码运行（M8 决定 E），只在 macOS 上测试过。C3Code 免费，按 Apache-2.0 许可证开源（见仓库的 `LICENSE`）。使用前请先读 [limitations.md](limitations.md)。

## 需要什么

| | 版本 | 说明 |
| --- | --- | --- |
| macOS | — | C3Code 检查 agent 进程的办法只在 macOS 上实现。别的系统上它找不到进程，就不会继续、合并或保存 |
| Node | 24.22.3 或更新（开发用 26.13.1） | M8 决定 F |
| Git | 2.38 或更新 | 合并用 `git merge-tree --write-tree` |
| pnpm | 用 Node 自带的 `corepack` | 不用单独安装 |
| Claude Code | 测试过 2.1.354（2026-12-22，只在对话里；O8 在终端里用的是 2.1.353） | 默认用你的 Anthropic API key（`ANTHROPIC_API_KEY`），按 token 计费；也可以用你自己的订阅登录（`--claude-auth subscription`，见第 3 节） |
| Codex | 测试过 codex-cli 0.174.0（M8 和 O8） | 用你自己的登录（`~/.codex`） |
| dsh（可选） | **只能是** 0.2.2-rc.5 | 只做执行 agent。其他版本 C3Code 不启动，要先测试 |

Claude Code 或 Codex 的版本和测试过的不同时，C3Code 照常使用，只提示一句（M8 决定 D）。

## 1. 取得源码并构建

```bash
git clone https://github.com/wikieden/C3Code.git c3code
```

```bash
cd c3code && corepack pnpm install --frozen-lockfile && corepack pnpm build
```

## 2. 登录各个 CLI

C3Code 不替你登录，也不读你的密码。用各 CLI 自己的方式登录一次：

- Claude Code：默认用 API key。在**启动 C3Code server 的 shell** 里设置 `ANTHROPIC_API_KEY`（Claude Console 里创建的 key）。C3Code 启动时读一次，只交给 Claude 的 bridge，Claude Code 在每次启动的新空文件夹里用它，别的 agent 看不到它。用订阅时，改为运行 `claude` 按提示登录，并在第 3 节加 `--claude-auth subscription`。
- Codex：运行 `codex`，按提示登录。登录信息在 `~/.codex`，C3Code 直接用这里的登录。
- dsh（可选）：在**启动 C3Code server 的 shell** 里设置 `DEEPSEEK_API_KEY`（例如写进 `~/.zshrc`）。C3Code 启动时读一次，只交给 dsh，别的 agent 看不到它。不要把 key 粘贴到聊天或任何 agent 的对话里。

## 3. 生成配置

在 C3Code 的目录里运行（模型 id 写你账号能用的）：

```bash
corepack pnpm c3code init --repo <你的项目> --claude-model <Claude 模型 id> --codex-model <Codex 模型 id>
```

它会：

- 在你登录 shell 的 PATH 里找 Claude Code、Codex 和 dsh，检查版本；
- 把配置写到 `~/.c3code/config.json`（只有你能读），数据放在 `~/.c3code/data`，agent 的 worktree 放在 `~/.c3code/agents`；
- 没找到的 CLI 不放进配置；找到 Claude Code 或 Codex 却没给模型 id 时停下来告诉你。

可选：`--claude-auth subscription` 让 Claude Code 用你已有的订阅登录（默认 `api-key`），`--dir <文件夹>` 换一个位置，`--port <端口>`（默认 5420），`--claude-cli <路径>`、`--codex-cli <路径>` 指定 CLI 的位置，`--force` 覆盖已有的配置。

为什么默认用 API key：Anthropic 的文档要求用 Agent SDK 做的产品使用 API key（[Agent SDK 说明](https://code.claude.com/docs/en/agent-sdk/overview)）。订阅登录是你自己选的选项，用的是你在 Claude Code 里已有的登录，按你和 Anthropic 之间的条款使用；C3Code 不收集、不保存也不转发这个登录。

**连续工作时间**：一个 agent 默认连续工作满 30 分钟就停下来问你。任务大时，可以在配置里加长，单位是分钟，1 到 1440 的整数。改了要重启 server；写错了，server 不启动。

```json
"workLimitMinutes": 90
```

## 4. 启动和打开

`init` 最后会打印这两条命令（路径是你的）：

```bash
node apps/server/src/main.ts ~/.c3code/config.json
```

```bash
corepack pnpm c3code open ~/.c3code/config.json
```

第一条启动 server（只监听 127.0.0.1），在另一个终端运行第二条，用系统浏览器打开界面。打开用的凭证只能用一次，不会显示出来；再打开时重新运行第二条。

## 5. 桌面 app（可选，macOS）

和 Orca、T3 Code 一样，C3Code 也可以作为一个独立的 Mac app 使用：一个窗口里就是 C3Code 的界面，不用开终端和浏览器。它是用 Electron 做的。

在 C3Code 的目录里生成它（第一次会下载 Electron，约 130 MB，并按 Electron 包里的 SHA-256 核对）：

```bash
corepack pnpm --filter @c3code/desktop package
```

生成的是 `apps/desktop/out/C3Code.app`，可以拖到「应用程序」文件夹。打开后它会：

- 读 `~/.c3code/config.json`（第 3 节生成的）。没有配置时，窗口里会告诉你怎么生成；
- 用你登录 shell 的环境（包括 `ANTHROPIC_API_KEY`、`DEEPSEEK_API_KEY`）和这个目录固定的 Node，从**生成它的这个 C3Code 目录**启动 server，然后自动登录窗口；
- 如果 server 已经在运行（例如你在终端里启动的），直接用它，退出时也不停它；
- 关掉窗口时 app 和 server 继续运行，点 Dock 图标重新打开。

**按 Cmd-Q 退出时**，如果还有 agent 在运行，app 会问你：

| 选择 | 会怎样 |
| --- | --- |
| 让它们继续 | 只有 app 退出。server 留在后台，对话和终端里的 agent 都照常工作，**也照常用你的额度**；要你批准的事等你回来。重新打开 app 就接上它们 |
| 停止它们 | 停止所有 agent、终端和 server。没做完的这一轮会中断，已经写好的文件还在。重新打开后，团队是「已中断」，你可以让它继续 |
| 取消 | 不退出 |

没有 agent 在运行时不问，直接全部停止。要停止留在后台的 agent，重新打开 app 再退出，选「停止它们」。你自己在终端里启动的 server，app 从不停止，也不问。

server 的输出写在 `~/.c3code/logs/desktop-server.log`（只有你能读），菜单「Server」里可以打开它，也可以改用浏览器打开界面。

## 6. 终端 agent 的 hook（可选）

只有在配置的 `terminal.programs`（以前叫 `terminal.workers`）里给 agent 指定了程序、并选择让它在终端里运行时（默认是对话，见 [limitations.md](limitations.md)）才需要。装上后，在终端里运行的 Claude Code 和 Codex 会告诉 C3Code：开始了一轮、做完了、在等你回答；它们的权限问题会在 C3Code 里出审批卡片，清单里的命令要你批准才运行。没有它，C3Code 不知道它们什么时候做完，不会自动把下一条消息打进终端，也没有审批卡片，拦不住清单里的命令。

```bash
pnpm c3code hooks status
```

```bash
pnpm c3code hooks install
```

也可以在界面里装：左下角「终端 agent 的 hook」列出配置里的程序，按「安装……」或「卸载……」。同样先列出要改的每个文件，你确认后才改；你看过以后文件又变了，就什么都不改，要重新看一次。

`install` 先列出要改的每个文件，等你回答 `y` 才改。只装一个时加上名字：`pnpm c3code hooks install claude`（或 `codex`）。需要 Claude Code 2.1.335、Codex 0.174.0 或更新的版本；太旧或没找到的会跳过。

**会改这些全局文件**（设置了 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME` 时，是那个文件夹里的）：

| 文件 | 改什么 |
| --- | --- |
| `~/.claude/settings.json` | 在 `hooks` 里，每个事件的最后加一条 C3Code 的 hook |
| `~/.codex/hooks.json` | 同上 |
| `~/.codex/config.toml` | 在末尾加上对这几条 hook 的信任记录（`[hooks.state."…"]`）；没有它，Codex 不运行新的 hook |
| `~/.c3code/agent-hooks/` | hook 运行的脚本 `hook.sh`，和安装记录 |

- 你自己的设置和 hook 不变，也还在原来的位置。改之前，原文件会复制到旁边：`*.pre-c3code`。
- 读不懂的设置文件（例如带注释的 JSON）不会改，会写明原因。
- **在 C3Code 的终端以外，这个 hook 什么都不做**：脚本读完输入就正常退出，不联网，也不写文件。
- C3Code 不打开 `~/.claude.json`、`~/.codex/auth.json` 等登录文件。
- **在 C3Code 的终端里，它会等你的回答**（O6）：程序要问你、或要运行清单里的命令时，hook 停在那里等卡片上的回答，再把「允许」或「拒绝」告诉程序。所以这两个事件的超时是 7 天，其他事件是 5 秒。它从不自己批准。
- **以前装过的，要再运行一次 `pnpm c3code hooks install`**：旧的 hook 只报告状态，不会等回答。`pnpm c3code hooks status` 会写「changed since」。
- 新的 hook 只对之后启动的 agent 有效。移动了 `~/.c3code` 或 `~/.codex` 后，要重新安装。

**agent 在终端里要不要问你**，在配置的 `terminal.access` 里选，改了要重启 server，只对之后启动的 agent 有效，正在运行的保持原来那一档。写了别的值，server 不启动。

| 值 | 谁来批准 |
| --- | --- |
| `"full"`（默认） | 没有人：写文件、运行命令前都不问 |
| `"auto"` | 程序自带的审阅模型，多数不问你；它可能判断错 |
| `"ask"` | 你：程序要问时出审批卡片 |

下面清单里的命令，三种都要你批准。各档的限制见 [limitations.md](limitations.md)。

**需要批准的命令**（默认：推送到 `main` 或 `master`、强制推送、`terraform apply`、`terraform destroy`）可以在配置里换掉。写了就代替整个默认清单，所以要保留的也写上；空的清单 `[]` 表示都不拦。改了配置要重启 server。

```json
"terminal": {
  "guarded": ["git push main", "git push --force", "terraform apply", "terraform destroy", "npm publish"]
}
```

每一条是程序名加上命令里必须出现的词。`git push` 后面的词是推送到的分支，`--force` 表示任何一种强制推送。写错了，server 不启动并说明是哪一条。**它只防失手，不是安全边界**，认不出什么见 [limitations.md](limitations.md)。

**卸载：**

```bash
pnpm c3code hooks uninstall
```

安装后没有别的改动时，文件恢复成和安装前完全一样，副本也删掉；原来没有的文件会删掉。安装后你又改过设置的，只去掉 C3Code 自己的条目，并告诉你副本在哪里。删除 C3Code 之前，先卸载 hook。

## 运行时会用到什么

- 每个 agent 用你自己的 key、订阅或账号，按各自的规则计费。Claude 用 API key 时按 Anthropic API 的 token 计费，dsh 按 DeepSeek API 的 token 计费。
- C3Code 只在你的项目里建 worktree 和新分支，不改你当前的分支和未提交的改动，不推送。
