# 安装和登录（C3Code v0.1）

> 2026-12-07，M8。v0.1 从源码运行（M8 决定 E），只在 macOS 上测试过。使用前请先读 [limitations.md](limitations.md)。

## 需要什么

| | 版本 | 说明 |
| --- | --- | --- |
| macOS | — | C3Code 检查 agent 进程的办法只在 macOS 上实现。别的系统上它找不到进程，就不会继续、合并或保存 |
| Node | 24.22.3 或更新（开发用 26.13.1） | M8 决定 F |
| Git | 2.38 或更新 | 合并用 `git merge-tree --write-tree` |
| pnpm | 用 Node 自带的 `corepack` | 不用单独安装 |
| Claude Code | 测试过 2.1.337 | 用你自己的订阅登录。**v0.1 不支持 Claude 的 API key**（你的决定，见 limitations.md） |
| Codex | 测试过 codex-cli 0.174.0 | 用你自己的登录（`~/.codex`） |
| dsh（可选） | **只能是** 0.2.2-rc.5 | 只做执行 agent。其他版本 C3Code 不启动，要先测试 |

Claude Code 或 Codex 的版本和测试过的不同时，C3Code 照常使用，只提示一句（M8 决定 D）。

## 1. 取得源码并构建

```bash
git clone <C3Code 的仓库地址> c3code
```

```bash
cd c3code && corepack pnpm install --frozen-lockfile && corepack pnpm build
```

## 2. 登录各个 CLI

C3Code 不替你登录，也不读你的密码。用各 CLI 自己的方式登录一次：

- Claude Code：运行 `claude`，按提示用订阅登录。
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

可选：`--dir <文件夹>` 换一个位置，`--port <端口>`（默认 5420），`--claude-cli <路径>`、`--codex-cli <路径>` 指定 CLI 的位置，`--force` 覆盖已有的配置。

## 4. 启动和打开

`init` 最后会打印这两条命令（路径是你的）：

```bash
node apps/server/src/main.ts ~/.c3code/config.json
```

```bash
corepack pnpm c3code open ~/.c3code/config.json
```

第一条启动 server（只监听 127.0.0.1），在另一个终端运行第二条，用系统浏览器打开界面。打开用的凭证只能用一次，不会显示出来；再打开时重新运行第二条。

## 运行时会用到什么

- 每个 agent 用你自己的订阅或账号，按各自的规则计费。dsh 按 DeepSeek API 的 token 计费。
- C3Code 只在你的项目里建 worktree 和新分支，不改你当前的分支和未提交的改动，不推送。
