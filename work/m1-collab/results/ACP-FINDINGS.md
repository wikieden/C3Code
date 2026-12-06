# dsh 和 Antigravity 接入检查（M2）

> 日期：2026-12-05。对应 [v0.1-plan.md](../../../v0.1-plan.md) 第 2 节「查清 dsh 和 Antigravity 的接入方式」，格式参照 [CLI-FINDINGS.md](CLI-FINDINGS.md)。
> **只运行了 `initialize`**（不建会话，不发提示词，不调用模型），在 scratchpad 的临时目录里做。没有读取登录文件（`~/.dsh/.credentials.yaml`、`~/.gemini` 里的登录信息）。agy 的设置只看了键名，没有看值。
> 来源：本机安装的包和它们的 README；[Antigravity 文档](https://antigravity.google/docs/ide/extensions/acp/)（ACP、CLI reference、Permissions、Settings、Sandbox、Conversations、FAQ）；[DeepSeek 开放平台条款](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html)（2026-04-29 生效）、[隐私政策](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html)（2026-02-10 更新）、[价格](https://api-docs.deepseek.com/quick_start/pricing)。
> 标记：**[实测]** 本机运行得到；**[文件]** 本机包里的文件；**[官方]** 官方网页；**[推断]** 没有直接证据。

## 1. 结论

| | dsh 0.2.2-rc.5 | Antigravity `agy` 1.5.24 |
| --- | --- | --- |
| ACP | `dsh --profile acp`，ACP v1，没有私有方法 [实测] | `agy acp`，ACP v1，带 `_meta.antigravity` [实测] |
| C3Code 的 MCP（HTTP） | **支持**，`mcpCapabilities.http: true` [实测] | **没有声明**，只能用 stdio；要按 5.2 第 1 步做 stdio 转发程序 [实测]。文档说 `--process-per-session` 时编辑器配置的 HTTP MCP 可用 [官方]，R0 再确认 |
| 关闭会话、取消 | `session/close`、`session/cancel` [实测][文件] | `session/close` [实测]；取消在 R1 测 |
| 审批 | `session/request_permission`，只有一次性的允许或拒绝 [文件] | 有，文档说已被规则允许或拒绝的操作不询问 [官方] |
| **不经审批的操作** | `workspace-write` 下，**工作区内的读写和命令都不询问**，只有越出沙箱时才询问 [文件]。改成 `read-only` 后，**每个写操作都要请求放宽、经过审批** [文件，R1 实测] | 默认**工作区内的读写不询问**；1.5.7 起默认 `auto` 模式还会不询问地运行「安全」命令 [官方]。ACP 会话用哪种模式，文档没写，R1 实测 |
| 委派和子 agent | 子 agent、agent team、workflow、技能、goal、网页、后台任务**都能用 `--patch` 关掉**，关掉后仍能启动 [实测] | 默认开着内置的 **swarm 插件**（「agent swarms」）[实测]；子 agent、swarm、`schedule` **没有找到按会话关闭的办法** [官方，没写] |
| 会话文件 | 写在 `DSH_HOME` 下；给每次启动单独的 `DSH_HOME` 就不碰 `~/.dsh` [实测] | 对话存在应用数据目录（SQLite）[官方]；**只运行 `initialize` 就在 `~/.gemini/antigravity-cli/log/` 写了一个日志** [实测]；`--log-file` 可以改日志位置 [官方] |
| 遥测 | `DSH_TELEMETRY_MODE=DISABLED` [文件] | `--disable-telemetry`（只在 ACP 的参数表里）[官方] |
| 登录 | 用户自己的 DeepSeek API key（环境变量）；不需要 ACP 登录（`authMethods: []`）[实测] | 用 agy 自己缓存的登录，C3Code 不碰 [官方] |
| 费用 | 按 DeepSeek API token 计费 | 用你账号的额度 |

**对 M4 的影响**：两者都只能是 `cooperative`（v0.1-plan 第 4 节），这一点得到确认。dsh 能把委派关干净，`read-only` 模式还可能让每个写操作都经过审批，比预想的好。Antigravity 有两个要在 R0/R1 先确认的风险：**swarm、子 agent 和 `schedule` 可能关不掉**，以及**工作区内的改动默认不询问**。按 5.2 第 2 步，关不掉就停下来由你决定。

## 2. dsh

### 2.1 安装和启动

- `dsh` 在 `/Users/wiki/.nvm/versions/node/v24.14.1/bin/dsh`，链接到 `@deepseek-ai/dsh/lib/bin.js`，第一行是 `#!/usr/bin/env node`。包要求 `node >= 24.9.0`，MIT 许可 [文件]。
- 登录 shell（`zsh -ilc`）找到的 `dsh` 和 `node` 是同一个 nvm 目录，Node **v24.14.1** [实测]。
- **C3Code 的做法**：从登录 shell 找到 `dsh`，取它的真实路径（`bin.js`），**用同一目录下的 `node` 显式运行**，不靠 `env node`。报告里记录这两个路径和 Node 版本（release-plan 2.5 第 6 条）。这样 C3Code 自己用 Node 26 时也不会影响 dsh。

### 2.2 `initialize`（实测，两次结果相同）

```json
{ "protocolVersion": 1,
  "agentInfo": { "name": "deepseek-harness-acp", "version": "0.0.1" },
  "agentCapabilities": {
    "mcpCapabilities": { "http": true },
    "promptCapabilities": { "image": false, "audio": false, "embeddedContext": false },
    "sessionCapabilities": { "close": {}, "list": {}, "resume": {} } },
  "authMethods": [] }
```

- 约 1–3 秒回答，stdout 只有 JSON-RPC，stderr 为空，关掉 stdin 后正常退出（code 0）。
- 文档写明不支持：`session/load`、删除、fork、额外目录、SSE MCP、modes、commands、plans、terminal、客户端文件操作、elicitation [文件]。
- **会话设置**：`session/new` 返回 `model` 和 `reasoning_effort` 两个选项；ACP 默认的路由是 `deepseek-official` 的 flash 模型 [文件]。

### 2.3 要关闭的功能（`--patch` 实测）

C3Code 的补丁（[dsh-c3code.patch.yml](dsh-c3code.patch.yml)，每项 `- id: X` 加 `disabled: true`），加上后 `--dump-config` 显示都已关闭，`initialize` 照常回答：

- 子 agent 和团队：`subagent`、`agent-team`、`tool-agent-team`、`subagent-spawn-in-process`、`subagent-fork-in-process`、`tool-subagent-control`、`tool-subagent`、`tool-subagent-fork`
- workflow：`workflow-ptc`、`tool-workflow`
- 网页：`web`、`web-search-deepseek`、`web-deepseek-api`、`web-fetch-http`、`tool-web`
- 技能：`skill`、`skill-filesystem`、`tool-skill`
- goal：`goal`、`goal-round-driver`、`command-goal`、`tool-goal`
- 遥测：`otel`、`session-telemetry-otel`；标题生成：`session-title`
- **后台任务：`tool-jobs`**。它在后台命令结束时**会给空闲的 agent 开一个新的轮**（「idle agents are woken by a follow-up turn」），违反「不能自己继续」。文档说不加载它就**不能开始后台任务** [文件]。

ACP 的 profile 里本来就没有 `schedule` 和外部委派（`subagent-oar`，可以委派给 Claude Code 和 Codex）[文件]。

还开着的工具：`tool-bash`、`tool-fs`、`tool-fs-search`、`tool-todo`、`tool-working-directory`、`tool-result-pruner`、`tool-executor-native`，以及挂载的 MCP 工具 [实测]。

**注意**：dsh 会读 `$DSH_HOME/cordis.patch.yml` 和 profile 自己的补丁 [文件]。用户的 `~/.dsh` 里如果有补丁，会改变上面的结果，所以要用单独的 `DSH_HOME`（2.5）。

### 2.4 沙箱和审批

- 模式来自 `DSH_PERMISSION_MODE`，默认 `workspace-write`；审批策略在 `danger-full-access` 时是 `never`，其他是 `ask` [文件]。`never` 是**不询问直接拒绝**，所以 C3Code 必须自己设这个变量，不能继承用户的。
- 沙箱的根目录是**会话的 `cwd`**（`session/new` 给的绝对路径），`process.cwd()` 只是后备 [文件]。worktree 共用的 `.git` 目录不在可写范围内，除非另外加 `additionalWritableRoots` [文件]。C3Code 不加。
- **什么时候询问**：bash 和文件工具在沙箱内直接执行；越出沙箱时，模型可以带 `sandbox_permissions` 和理由重试一次，这时才发审批 [文件]。所以：
  - `workspace-write`：worktree 里的改动和命令**都不询问**，只能事后比较发现。
  - **`read-only`**：写操作在沙箱里被拒绝，模型要放宽到 `workspace-write` 就必须经过审批 [文件]。这可以让 dsh 的每个写操作都经过 C3Code，**R1 要实测**。读文件仍然不限制。
- 沙箱管文件，**不管网络** [文件，v0.1-plan 第 4 节]。
- 审批只有一次性的允许和拒绝，结果作为工具结果给模型，**没有附说明的字段** [文件]。拒绝说明要像 Codex 一样，作为下一条消息送过去。

### 2.5 主目录、会话文件和遥测

- 给每次启动一个空的 `DSH_HOME`（和 `HOME`、`TMPDIR`）时，dsh 只写了 `DSH_HOME/{profiles/acp,storages}` 和 `TMPDIR/{node-addon-native-custom-loader-501,dsh-spill-*}` [实测]。不设时会写 `/tmp/node-addon-native-custom-loader-501` [实测，M3 期间]。
- 会话用 JSONL 保存在 `DSH_HOME` 下（`session-persistence-jsonl`）[文件]。**C3Code 的做法**：每次启动用单独的 `DSH_HOME`，结束后作为这次运行的临时文件删除，不碰 `~/.dsh`。
- 遥测默认是 `FEEDBACK_ONLY`，发到 `dsh-otel-collector.deepseeksvc.com`；`DSH_TELEMETRY_MODE=DISABLED` 完全关闭 [文件]。C3Code 设 `DISABLED`，补丁里也关掉 `otel`。

### 2.6 登录和使用规则

- 登录：dsh 自己的凭据文件（在 `DSH_HOME` 里）优先于环境变量 `DEEPSEEK_API_KEY` [文件]。用单独的 `DSH_HOME` 后只剩环境变量。按决定 1，key 由 C3Code 单独设置。注意 M3 的真实测试为了隔离把 `DEEPSEEK_API_KEY` 设成了空，M4 要按 agent 传给 dsh。
- **DeepSeek 开放平台条款**（2026-04-29 生效）[官方]：
  - 允许把模型能力集成进下游系统（1.1）；**没有提到**本机或开源的 agent 软件，也没有禁止自动化使用。
  - key 要保密，不能分享或公开，不能放进浏览器等客户端代码（2.2）。C3Code 只在本机把用户自己的 key 传给用户自己装的 dsh，不保存、不写进日志。
  - 不能使用 DeepSeek 的名称或标志暗示官方合作（5.2–5.3）。C3Code 界面写「dsh（DeepSeek）」这种说明性的名字没问题 [推断]，不用标志。
  - 违约时可以不通知就限制或暂停（7.2）。适用中国法律（10.1）。
- **数据** [官方]：隐私政策说个人数据存放在中国，会用于训练和改进模型，有「选择退出训练」的权利但没写怎么做；保存到账户删除为止。**看不出 API 流量是否同样适用**，也没有零保存的选项。开始前要告诉用户：dsh 发出的代码和命令输出会到 DeepSeek（中国）。
- **价格**（`deepseek-flash`，每百万 token，美元）[官方]：输入命中缓存 $0.003/$0.006，未命中 $0.15/$0.30，输出 $0.60/$1.20（非高峰/高峰；高峰是工作日 UTC 01–04、06–10 点）。旧名 `deepseek-v4-flash` 仍可用，按 flash 计价。

## 3. Antigravity

### 3.1 安装和启动

- `agy` 在 `/Users/wiki/.local/bin/agy`，是 1.5.24 的单个可执行文件（约 235 MB），不依赖 Node [实测]。plan 里写的 1.5.21 已经更新。
- `agy acp` 的参数 [实测]：`--disable-telemetry`、`--include-default-customizations`（默认 true）、`--sandbox`、`--process-per-session`、`--log-file`、`--app-data-dir`、`--gemini-dir`、`--add-dir`、`--agent`，以及**不能用的 `--dangerously-skip-permissions`**。`agy acp` 没有 `--mode` 和 `--settings`（主命令有）。

### 3.2 `initialize`（实测）

```json
{ "protocolVersion": 1,
  "agentInfo": { "name": "Antigravity ACP Server", "version": "1.5.24" },
  "agentCapabilities": {
    "loadSession": true,
    "promptCapabilities": { "image": true, "audio": false, "embeddedContext": true },
    "sessionCapabilities": { "resume": {}, "close": {}, "load": {}, "list": {}, "additionalDirectories": {}, "fork": {} },
    "auth": { "logout": {} },
    "_meta": { "antigravity": { "tier": true, "systemPrompt": { "append": true } } } },
  "authMethods": [ "oauth-personal", "oauth-business", "gemini-api-key", "agent-platform" ] }
```

（`authMethods` 只列了 id。`loadSession` 和 `sessionCapabilities` 还各有一份 snake_case 的重复字段。）

- 0.1 秒回答，正常退出。
- **没有 `mcpCapabilities`**：按 ACP，只能认为支持 stdio MCP。C3Code 用 stdio 转发程序连到自己的 HTTP 端点（5.2 第 1 步）。文档说 `--process-per-session` 时 HTTP MCP 可用 [官方]，R0 试一次，能用就不需要转发程序。
- `_meta.antigravity.systemPrompt.append`：可以在系统提示后追加内容（C3Code 的角色说明可以放这里）[推断]。按「只按声明的能力工作」，这是 Antigravity 专用的处理，要单独列出。

### 3.3 审批和不经审批的操作 [官方]

- 设置在 `~/.gemini/antigravity-cli/settings.json`：`permissions.allow/ask/deny`（Deny > Ask > Allow），`toolPermission`（默认 `request-review`，写入、命令、网页、MCP 前询问，除非有允许规则），`agentMode`（1.5.7 起默认 `auto`），`allowNonWorkspaceAccess`（默认 false）。
- **默认不询问的**：工作区内的读和写；`auto` 模式下的「安全」命令（`auto` 需要终端沙箱，企业账号没有）。
- ACP 会话用哪种模式、会不会因为 `auto` 自动执行命令，**文档没写**。
- 你的 `settings.json` 只有 `trustedWorkspaces`（2 项），没有 `permissions` [实测，只看键名]。`config/config.json` 里 `userSettings.sandboxEnabledAtV2Migration: true` [实测]。
- **C3Code 的做法**：不改用户的 `settings.json`（v0.1-plan 5.3「不改配置」）。R1 测：(1) 工作区内写文件会不会发 `session/request_permission`；(2) 命令会不会不询问就执行。用 `--sandbox` 启动，让命令至少关在沙箱里（无网络，只能写项目和临时目录）。**没有审批的改动按 5.2 第 6 步在事后全部列出**。

### 3.4 子 agent、swarm、技能和 `schedule`

- `~/.gemini/config/config.json` 里内置插件 **`swarm` 是开着的**；插件说明只有一句「Unlock the power of agent swarms」[实测]。
- 内置技能：`document_deliverables`（`builtin/contrib/skills`）[实测]。
- 文档里**没有**按会话或按启动关闭子 agent、swarm、技能或 `schedule` 的设置、参数、环境变量或 ACP `_meta` [官方]。`agy plugin disable` 会改用户的全局配置，C3Code 不能用。
- 可以试的：`--include-default-customizations=false`（名字看像是不加载默认的定制，**作用没有文档**）；`--app-data-dir` / `--gemini-dir` 指到这次启动自己的目录（这样也不会读到用户的插件配置，**但登录也在这些目录里**，可能就登录不了）。
- **R0 要先确认**：会话开始时工具列表里有没有子 agent、swarm、`schedule`。关不掉就停下来由你决定（5.2 第 2 步），比如只让它做审阅 agent（决定 4 的 B）。

### 3.5 会话文件、日志和遥测

- 只运行 `initialize` 就写了 `~/.gemini/antigravity-cli/log/acp-server-<时间>-<pid>.log` [实测]。用 `--log-file` 改到这次启动的目录 [官方]。
- 对话存在应用数据目录的 SQLite 里，按工作目录区分；**文档没有不保存的选项** [官方]。按 5.2 第 5 步，报告写明位置（`~/.gemini/antigravity-cli/conversations`），C3Code 不读也不清理。
- `--disable-telemetry`：「Disable telemetry for this server」[官方]，不清楚是否也影响本地日志。另外，「改进模型」的数据共享开关保存在账户里，不在 `settings.json` [官方]。开始前要按 v0.1-plan 5.1 的第 4 点告诉用户。

### 3.6 使用规则

已在 v0.1-plan 5.1 写过（2026-12-03 读的条款）。这次没有发现新的变化。FAQ 仍然写明允许通过 ACP 包装未修改的 agy，不允许在第三方软件里直接用它的 OAuth 凭据 [官方]。

## 4. 留到 M4 R0/R1 的问题

| 问题 | 在哪一步测 |
| --- | --- |
| dsh 用 `read-only` 时，写操作是否每次都发 `session/request_permission`，拒绝后会不会绕开 | R1 |
| dsh 关掉 `tool-jobs` 后，长命令超时会怎样 | R1 |
| agy 能否挂载 HTTP MCP（加 `--process-per-session`），不行就用 stdio 转发 | R0 |
| agy 会话里的工具列表有没有子 agent、swarm、`schedule`；`--include-default-customizations=false` 的作用 | R0 |
| agy 在 ACP 里写文件和运行命令会不会询问；会话的默认模式 | R1 |
| agy 新建的 `.gemini/skills`、`.agents/skills`（5.2 第 3 步） | R0 |
| 两者停止后的进程树、旧凭据被拒绝 | R0、R1 |
