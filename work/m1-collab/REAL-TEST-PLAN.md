# M1 真实 agent 测试计划

> 2026-12-01。依据见 [接入检查](results/CLI-FINDINGS.md)。**2.1 中的 4 个包已获批准并安装**（2026-12-01，见 2.1.1）。**Codex 接口文件也已生成并核对**（见 [核对结果](results/CODEX-SCHEMA-CHECK.md)）。**账号、模型和费用限额也已按 2.2 和 2.3 确定**（2026-12-01）。**每一步真实测试仍要单独批准**，所以还没有启动 agent 或使用 API key。
>
> 目标：测试 [ui-design.md](../../ui-design.md) 6.1。除了协作，还要检查真实进程的停止和重启。**不测试编写代码。**

## 1. 先做模拟测试（不产生 agent 费用，不需要新包）

**已完成（2026-12-01）**：8 项都已通过模拟测试和反向检查，Node 26 和 Node 24 都通过了全部检查，见 [M1 报告](results/M1-SIM-REPORT.md) 第 8 节。涉及真实 CLI 的部分还要在第 4 节的 R0 和 R1 中检查。

**真实测试只使用 Node 26.13.1**，不在 Node 24 上重复，以节省时间和费用。

## 2. 需要单独批准的内容

### 2.1 安装和本机操作

| 包 | 计划版本 | 用途 |
| --- | --- | --- |
| `@anthropic-ai/claude-agent-sdk` | **0.3.333** | 控制 Claude Code 2.1.333 |
| `zod` | 4.6.7 | 只满足 Claude SDK 的 peer dependency |
| `@anthropic-ai/sdk` | 0.93.0 | 只满足 Claude SDK 的 peer dependency。使用 T3 的版本，这也是要求的最低版本 |
| `@modelcontextprotocol/sdk` | 1.32.2 | 只满足 Claude SDK 的 peer dependency。使用 T3 的版本，它有 17 个直接依赖 |

- **先只解析版本**，列出全部间接依赖并检查。发现新的风险或安装脚本时，先停下来询问用户。然后才下载和安装。
- 保留现有的安全设置：固定版本、检查校验值、发布超过 24 小时、不运行安装脚本，也不使用 npm token。不下载 SDK 自带的 Claude 程序，使用本机已安装的版本。只安装到 `work/m1-collab`，不全局安装。
- Codex 不需要安装 npm 包。**已用本机的 Codex 0.172.0 生成接口文件并核对**（2026-12-01，没有启动 agent、登录或联网），见 [核对结果](results/CODEX-SCHEMA-CHECK.md)。**用户决定首次真实测试只用普通接口**（2026-12-01），不设置 `experimentalApi`。因此不能限制 Codex 可读的文件，见第 3 节。
- 开始前要再次核对两个 CLI 的版本和官方条款。版本变了就停下来，更新计划。测试期间关闭 Claude 的自动更新和 Codex 启动时的更新检查。

#### 2.1.1 检查和安装结果（2026-12-01）

**4 个包已经安装，Node 26.13.1 上的 7 项检查和 128 个测试都通过。** C3Code 的代码还没有使用这些包，所以这只能说明安装没有影响现有功能，**不能说明 SDK 能正常工作**。没有运行 SDK 或真实的 agent，也没有使用 API key。

- **重新检查**（14:13，0.3.333 已发布超过 24 小时）：和准备好的 lockfile 相比，只增加了 SDK 这 1 个包。97 个新包和原有的 193 个包都没有已知漏洞，没有查不到的内容；新包没有安装脚本或停用警告。290 个包的校验值都和 npm 一致（`results/18-*` 到 `22-*`）。
- **安装**：增加 97 个包，其中下载 94 个、复用本机已有的 3 个；没有改动原有的包。没有运行安装脚本，没有安装 8 个平台的 Claude 程序，新包里也没有找到 macOS 程序文件（`results/23-*`、`24-*`）。新包解压后约 27.4 MB。原有的 `fsevents` 安装脚本仍被禁止；pnpm 提示的 `tsdown` agent skills 没有批准，M0 时就有这个提示。
- **测试**：只在 Node 26 上运行了一次，全部通过（`results/25-*`）。Node 24 的 lockfile 已更新并检查，**但没有在 Node 24 上安装或测试**。
- **SDK 不是开源许可证**：`LICENSE.md` 写明保留所有权利，使用时要遵守 [Anthropic 的法律条款](https://code.claude.com/docs/en/legal-and-compliance)。**发布前要确认能否随 C3Code 一起分发**，不能只看 npm 包能不能安装。
- **使用 SDK 时会收集数据**：SDK 的 README 说明，Anthropic 会收集使用数据和相关的对话内容。真实测试只使用虚构的数据；R0 前要核对可以关闭哪些收集。
- **0.3.334 已在今天发布**：没有使用。0.3.333 才对应本机的 Claude Code 2.1.333，也是用户批准的版本。

以下是安装前的记录。当时还没有下载任何包，除了 0.3.333 本身，其他包都检查过了。

- **新增 96 个包**（计划里的 3 个 peer dependency 和它们的全部依赖），没有改变原有的包。0.3.333 没有普通依赖，SDK 自带的 8 个平台的 Claude 程序都已排除，所以安装时**预计只会再增加 SDK 这 1 个包**。完整列表见 `results/11-new-packages.txt`。
- **检查结果**：96 个包都没有安装脚本或停用警告，没有已知漏洞；都有校验值，来自 npm 官方源，发布都超过 24 小时。许可证是 MIT、ISC 和 BSD。解压后约 22.2 MB，不包括 SDK（约 5.3 MB）。M1 原有的 193 个包也没有已知漏洞。**这些检查不能保证包里没有恶意代码。**
- **24 小时限制有效**：当时加入 0.3.333，pnpm 会拒绝，lockfile 也没有变化。
- **安装前检查过的配置**保存在 `results/install-prep`，不包括 SDK。实际安装的配置在 `project`。

**我判断错了一次，已经纠正**：`cross-spawn` 两年没有更新，然后在 9 小时内发布了 3 个版本，而且没有构建来源证明。我怀疑它有风险，固定到 T3 和 Orca 使用的 7.0.6。再次检查时发现，**7.0.6 有严重漏洞** [CVE-2026-137199](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)（只影响 Windows）。这几个版本是正常的安全更新：7.1.0 修复了漏洞，7.1.1 继续修复，7.1.2 修复了由此引起的问题。所以取消了固定，使用 7.1.2。

- **近期连续发布只说明要进一步检查，不能证明有风险。** 要先看官方公告和发布说明，再决定。
- **不能因为 T3 或 Orca 使用，就认为一个版本是安全的。** 每次更换或固定版本后，都要重新检查。

### 2.2 账号和 API key

> **改为使用订阅（用户决定，2026-12-01）。** 用户要求像 Orca 和 T3 Code 一样使用 Claude 和 ChatGPT 订阅。R0 默认改用订阅，下面的 API key 方案保留为 `--auth api-key`。这只是本机测试的做法；**C3Code 发布时能否支持订阅登录，仍按 [接入检查](results/CLI-FINDINGS.md) 第 2 节，在发布前向两家确认。**
>
> **订阅登录的做法：**
>
> - **Claude：默认直接用现有的登录（用户要求和 Orca、T3 Code 一样，2026-12-01）。** 使用真实的 `HOME`，不设置 `CLAUDE_CONFIG_DIR`，不在环境变量里传凭据。macOS 的 Claude 登录保存在钥匙串里，改了 `HOME` 就找不到，T3 Code 的代码也这样说明。仍然设置 `tools: []`、`settingSources: []`、`strictMcpConfig` 和 `persistSession: false`，所以不加载你的设置文件、hooks 和 MCP server，也不保存会话。R0 不写入 `~/.claude`，只检查运行期间改动过的 `~/.claude` 文件和 `~/.claude.json` 里有没有 C3Code 的凭据，不打开 `.credentials.json`。
> - **Claude 的另一种做法（`--claude-login token`）**：你在自己的终端运行 `claude setup-token`，它会打印一个有效期一年的 token，并且不保存。R0 隐藏读取这个 token，只把它作为 `CLAUDE_CODE_OAUTH_TOKEN` 传给 Claude Code，不设置 `ANTHROPIC_API_KEY`（API key 的优先级更高）。仍使用临时的 `HOME` 和 `CLAUDE_CONFIG_DIR`，不读取 `~/.claude` 和钥匙串里的现有登录。测试结束后可以在 Claude 账号设置里撤销这个 token。
> - **Codex：直接使用 `~/.codex` 里现在的登录（用户决定，2026-12-01）。** 我建议过另外登录一次，用户选择直接共用，和 Orca、T3 Code 一样。R0 的做法：
>   - **不写入、不删除 `~/.codex` 里的任何文件。** 设置用 `-c` 参数传入，不改你的 `config.toml`；参数里没有凭据。thread 设为 `ephemeral`，并设置 `history.persistence = "none"`，不保存会话。不设置 `forced_login_method`，因为登录方式不符时，Codex 会退出你的登录。
>   - 关闭命令工具、子 agent、网页搜索、hooks、apps、memories、内置 skills 和插件。你在 `config.toml` 里配置的 MCP server，只在这个 thread 里关闭，配置不变。
>   - 只检查运行期间改动过的文件里有没有 C3Code 的凭据，不打开 `auth.json` 和 `.env`，较早的文件也不打开。
>   - **还会加载你的全局 `~/.codex/AGENTS.md`**，Codex 没有关闭它的设置。R0 只允许这一个说明文件，并写进报告。R1 以后 agent 会看到你的个人说明，测试结果可能因此不同。
>   - 你的其他设置（例如 `.env`、profile 或插件的单独设置）仍可能影响测试。R0 会检查登录类型、MCP server 和工具，发现不符就判为不通过。
>   - Orca 也在使用 `~/.codex`，两边会同时运行。
>   - 另一种做法（`--codex-login separate`）仍然保留：在 `~/.c3code-test/codex-home` 里用同一个 ChatGPT 账号另外登录，只给 C3Code 用。
> - **和 Orca、T3 Code 的比较**（读了本地源码，Orca `c1bd89d1`，T3 Code `c959fac8`，2026-12-01）：
>   - **方式相同**：两者的结构化会话都用 Claude Agent SDK 的 `query()` 和 `codex app-server`，和 C3Code 一样。Orca 另外有在终端里运行 CLI、读取终端输出的方式，C3Code 不用。
>   - **登录相同**：都直接用 `~/.claude` 和 `~/.codex` 的现有登录，只在用户设置了单独的账号文件夹时才改 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME`。
>   - **C3Code 更严格的地方**：两者都会加载用户的 Claude 设置（Orca 用 `settingSources: ['user','project','local']`），Orca 还会往 `~/.claude/settings.json`、`~/.claude.json`、`~/.codex/hooks.json` 和 `config.toml` 写入 hooks 和信任设置。C3Code 不加载这些设置，也不写入。两者都使用 Codex 的实验接口（`experimentalApi: true`）；C3Code 按用户的决定只用普通接口。
>   - **`remoteControl/status/changed`**：T3 Code 收到后直接忽略，Orca 把它显示成状态。C3Code 只在状态是 `disabled` 时忽略，其他状态都停止团队。
> - **费用**：使用订阅额度，不产生 API 费用。R0 不发送提示词，预计不使用额度。2.3 节的 API 限额只适用于 `--auth api-key`；订阅的用量上限由订阅本身决定。
>
> 以下是原来的 API key 方案（2026-12-01 用户同意，现在作为备用）。

- **建议为这次测试分别创建一个 Anthropic API key 和一个 OpenAI API key**，放在单独的 workspace 或 project 里。不使用现有的 Claude 或 ChatGPT 登录。
- API 用量和订阅分开付费，可能需要先充值。**由你自己创建、充值、设置限额和输入 API key。** 不要把 API key 发到对话里，我不会输入或查看它。
- 测试程序会在**你自己的终端**里隐藏输入 API key，只在测试期间保存在内存中。每个 key 只通过环境变量传给对应的 CLI，不传给其他进程，也不写入命令行、文件或日志。**同一系统用户的其他程序仍可能读取进程的环境变量。** 测试后请停用这两个 key。
- 使用临时的 `CLAUDE_CONFIG_DIR` 和 `CODEX_HOME`，不复制或读取现有的登录信息。Codex 使用自定义的 model provider 和 `env_key`，不运行 `codex login`。**R0 要确认没有使用现有登录；如果不能确认，就停止。** 完成检查后，删除临时文件夹。

### 2.3 模型和费用

> **用户已同意这一节的模型和限额（2026-12-01）。** 开始 R0 前，要再次核对模型名称和官方价格；有变化就先询问用户。

| | 计划使用的模型 | 官方 API 价格（每百万 token） |
| --- | --- | --- |
| Claude | Claude Opus 5.5 | 输入 $4，输出 $20（[价格](https://platform.claude.com/docs/en/about-claude/pricing)） |
| Codex | GPT-6.2 Sol | 短上下文：输入 $2，输出 $10（[价格](https://developers.openai.com/api/docs/pricing)） |

- **估算**：每次协作约 $1，**12 次约 $12**。按每家每次最多 10 个模型请求计算：Claude 每次共输入 10 万 token，Codex 共输入 15 万 token，两家各输出 8,000 token，不计缓存。**这不是实测结果，实际费用可能不同。** 这个估算不包括 R1 的 2 次单独测试；如果用量相近，它们共约增加 $1，**合计约 $13**。
- **建议的总限额**：Anthropic $15，OpenAI $10，**合计 $25**。在能设置的地方，由你先在后台设置；开始前要确认限额会停止请求，还是只会发送提醒。如果任何一家不能设置可靠的上限，就先询问你。
- **测试程序的限制**：Claude 每个进程设置 `maxBudgetUsd: 0.50`；每次最多运行 10 分钟，每个 agent 最多 10 轮。累计的估算用量达到任何一家的限额，就停止全部测试。**这些限制不能保证费用绝不超过限额**，因为已经开始的请求仍可能继续收费。
- 不使用 Fast mode、网页搜索或子 agent。
- **改用订阅登录后（2026-12-01）**：上面的金额是按 API 价格的估算，用来比较用量。订阅登录不按这些价格收费，用量计入你的 Claude Pro 和 ChatGPT Pro 套餐额度，可能达到额度上限；后台的 API 限额对订阅不起作用。`maxBudgetUsd: 0.50` 仍然生效，它按 Claude Code 自己估算的费用停止。每一步仍记录 token 用量和按 API 价格估算的金额。

## 3. 怎样隔离测试

- **任务和数据都是虚构的**，不使用任何真实项目。每个 agent 的工作目录都是单独的空文件夹，不在 C3Code 里。例如，一个执行 agent 为虚构的产品写一句说明；它必须先问主 agent 使用哪个名称。
- **Claude**：`tools: []`、`settingSources: []`、`strictMcpConfig: true`，不保存会话（重启测试除外）。关闭后台任务，只允许 C3Code 的 MCP 工具。
- **Codex**：每个 agent 使用单独的 app-server 和只读权限，**只用普通接口**。关闭命令工具、子 agent、网页搜索、apps、hooks 和 memories。命令不继承环境变量。只自动允许 C3Code 的 MCP 工具，其他审批全部拒绝。
  - **不能限制 Codex 读取文件**：普通接口的只读设置只禁止写入和联网。所以工作目录必须是空的；一轮中出现命令、改文件、网页搜索、子 agent、`sleep` 等内容，就停止团队。**这只能在发生后停止**，读到的内容可能已经发给 OpenAI。R0 要确认关闭命令工具后，Codex 是否还有读取文件的途径；如果有，就停止测试并询问用户。
- **开始前必须检查工具列表。** 如果还有能读写文件、运行命令、访问网络或启动子 agent 的内置工具，就不发送第一条消息，先修改隔离方式。
- C3Code 只监听 `127.0.0.1`。凭据通过 stdin 传递，不放进命令行或环境变量。API key 要传给 CLI 的环境，所以第一次测试必须关闭命令工具。
- **agent 的模型请求会发送给 Anthropic 和 OpenAI**。只收集必要的日志，并隐藏凭据。不把日志、会话或响应放进 Git。

## 4. 测试顺序和次数

**启动前要告诉测试 agent：** 由 C3Code 主动通知，不要反复查询。这样测试的是正式设计，而不是 agent 的默认习惯。通过提示词得到的结果，**不能说明没有这些说明时也能成功**。

| 步骤 | 内容 | 次数 |
| --- | --- | --- |
| **R0 连接** | 启动 CLI、连接 MCP、检查工具、身份、命令行和进程，再关闭。**不发送提示词，预计不使用模型**，但 CLI 可能会联网 | 每家 1 次 |
| **R1 单独测试** | 分别测试 Claude 和 Codex 能否完成一轮，并使用一个指定的工具 | 共 2 次，需要使用模型 |
| **R2 两种协作** | Claude 带 Codex，再由 Codex 带 Claude：计划 → 你确认 → 分配任务 → 提问 → 回答 → 提交结果 → 审阅 | 每种 1 次，共 2 次 |
| **R3 停止和恢复** | 两种组合都测试重复请求、工作中停止、server 重启、拒绝旧凭据，以及由你确认后继续 | 每种 1 次，共 2 次 |
| **R4 重复** | 再运行 R2，检查结果是否稳定 | 每种 3 次，共 6 次。**你决定跳过，标记为完成（2026-12-03），没有运行** |
| **重试** | 只用于修复后的失败。重试前先说明原因 | 最多 2 次 |

R2–R4 加上重试，**最多运行 12 次协作**；R1 另有 2 次单独测试。每完成一步就停下来报告结果和费用，你同意后再进入下一步。

### 4.1 R0 程序（2026-12-01 写好并加入订阅登录；Codex 和 Claude 分别在 2026-12-01 和 12-02 通过）

**程序已经写好，并用模拟程序测试过，但还没有连接真实的 Claude Code 或 Codex。** 运行 R0 需要你另外批准。

- **位置**：`project/r0/`（R0 本身）和 `project/agents/`（两个桥接程序）。C3Code 先启动桥接程序，再由它在同一个进程组里启动 CLI。C3Code 的凭据和 API key 只通过标准输入传给桥接程序；API key 只放进 CLI 的环境变量。
- **Claude**：通过 Claude Agent SDK 启动，不开启内置工具，不读取设置文件，只连接 C3Code 的 MCP server，不保存会话，使用新的空 `HOME` 和 `CLAUDE_CONFIG_DIR`，费用上限 0.5 美元。
- **Codex**：运行 `codex app-server`，只用普通接口。使用临时的 `CODEX_HOME` 和自定义 model provider，关闭命令工具、子 agent、网页搜索和统计；审批设为「需要时询问」，沙盒为只读。
- **检查 9 项**：使用了指定的登录方式（订阅时：Claude 只用 `setup-token` 的 token，Codex 是 ChatGPT 登录；API key 时：只用 API key）；MCP 已连接并列出工具；只有 C3Code 的工具；设置已生效；没有开始一轮；进程的命令行和环境变量里没有凭据（API key 只能在 CLI 自己的环境变量里）；临时文件里没有凭据；停止后没有剩下的进程；桥接程序没有出错。报告里出现任何凭据，R0 就报错并且不保存报告。
- **测试结果**：用模拟的 Codex 和模拟的 Claude SDK 运行了 11 次（正常、使用订阅或 ChatGPT 登录、凭据写进文件或命令行、未知消息、审批请求、多余的 MCP server、设置没有生效），每次的结果都符合预期。在 Node 26.13.1 上 7 项检查和 149 个测试都通过（日志 `26-*`）；**没有在 Node 24 上运行**。
- **Claude 改为直接用现有登录后**：又用模拟程序测试了 3 种情况（正常、实际用了 API key、凭据写进 `~/.claude`）。7 项检查和 163 个测试都通过（日志 `30-*`）。模拟程序不能说明真实的 Claude Code 用钥匙串登录时，`accountInfo` 会怎样报告。
- **改为直接使用 `~/.codex` 后**：又用模拟程序测试了 4 种情况（正常且没有改动文件夹、MCP server 没有关闭、多出说明文件、运行期间的文件里有凭据）。7 项检查和 159 个测试都通过（日志 `28-*`）。模拟程序不能说明真实的 Codex 会不会在 `config/read` 里显示 `-c` 的设置，也不能说明它会不会关闭这些 MCP server。
- **加入订阅登录后**：又用模拟程序测试了 5 种情况（两家的订阅登录正常、两家实际用了 API key、凭据写进 Codex 登录文件夹），并测试了不会清空没有标记的文件夹。7 项检查和 155 个测试都通过（日志 `27-*`）。模拟程序**不能说明真实 CLI 用 `setup-token` 的 token 时，`accountInfo` 会怎样报告**；如果报告的方式不同，R0 会判为不通过，要看报告后再改。

**第一次真实运行：Codex，没有通过（2026-12-01 21:21，报告在 `results/r0-runs/`，不提交）**

- 使用 `~/.codex` 的现有登录，模型 `gpt-6.2-sol`，没有发送提示词。
- Codex 在 `initialize` 之后马上发出 `remoteControl/status/changed`。C3Code 没有把它列为已知消息，所以当作未知消息停止了团队。还没有读取账号、设置和 MCP，所以这 4 项都不通过；进程里和临时文件里没有凭据，停止后也没有剩下的进程。`~/.codex/config.toml` 运行前后相同。
- **修改**：这条通知在 Codex 的普通接口里。状态是 `disabled` 时忽略；`connecting`、`connected` 或 `errored` 表示另一个应用可能控制这个 agent，仍然停止团队。桥接程序会记录状态，不记录 ID。7 项检查和 160 个测试都通过（日志 `29-*`）。**还没有重新运行 R0。**
- 这说明模拟程序会漏掉真实 CLI 的消息。每次真实运行发现的新消息，都要先查接口文件，再决定怎样处理。

**第二次真实运行：Codex，没有通过（2026-12-01 21:44，修复后的第 1 次重试）**

- **通过 6 项**：使用 ChatGPT 订阅（pro）和 `openai`；设置都已生效，只加载了允许的 `~/.codex/AGENTS.md`，thread 是 `ephemeral`，没有会话文件；remote control 是 `disabled`；没有开始一轮；临时文件和运行期间改动的文件里没有凭据；停止后没有剩下的进程；桥接程序没有出错。`~/.codex/config.toml` 运行前后相同。
- **没有通过 3 项**：
  - **MCP server 没有全部关闭。** `config.toml` 里的 13 个按名称关闭后，工具数都是 0，但仍在列表里。另外 4 个来自插件或 ChatGPT 应用（`codex_app`、`computer-history`、`cua_repl`、`event-stream`），没有关闭，后 3 个共有 11 个工具。所以 C3Code 没有把 agent 当作已就绪，「就绪」和「只有 C3Code 的工具」都不通过。这是正确的结果。
  - **没有检查到进程。** 团队停止得太快，R0 原来只在就绪后检查进程。
- **修改**：
  - 开始 thread 之前，先列出所有 MCP server（按 `nextCursor` 读完所有页），每一个都关闭：`config.toml` 里的按名称关闭，插件的通过插件设置关闭（包括整个插件）。名称里有点号的无法这样设置，会写进报告。
  - 关闭后仍在列表里的 server，只有状态是 `disabled` 且没有工具时才允许。报告会记录每个 server 的状态和所属插件。
  - R0 在等待期间每 2 秒检查一次进程，agent 没有就绪也能检查到。
  - 新增 3 个模拟测试（插件的 server 没有关闭、列表分两页、慢启动后失败也检查到进程）。7 项检查和 165 个测试都通过（日志 `31-*`）。**还没有重新运行 R0。**
- **不确定的地方**：真实的 Codex 是否接受用插件设置关闭插件的 server，关闭后状态是否是 `disabled`，都要重新运行才知道。如果仍然关不掉，可以改用 `--codex-login separate`：单独的文件夹里没有你的插件和 MCP server。

**第三次真实运行：Codex，8 项通过，1 项没有通过（2026-12-01 22:03，修复后的第 2 次重试，已用完计划的重试次数）**

- **通过 8 项**：ChatGPT 订阅（pro）；就绪，MCP 协议 2025-06-18；只有 C3Code 的 5 个工具，13 个 server 列为 `disabled` 且没有工具，4 个插件的 server 没有出现；设置生效；没有开始一轮；文件里没有凭据；停止后没有剩下的进程；桥接程序没有出错。`~/.codex/config.toml` 运行前后相同。
- **没有通过**：检查了 15 个进程，其中 3 个无法读取，因为它们在列出和读取之间就结束了。
- **更重要的发现：R0 启动了你的 MCP server。** 为了在 thread 开始前列出所有 server，桥接程序调用了不带 thread 的 `mcpServerStatus/list`，Codex 为此启动了每个 server。进程里有 Python、**2 个 `ssh` 连接**、Computer Use 的客户端、`node_repl`、ChatGPT 应用里的 codex 和 zsh。它们都在 C3Code 的进程组里，R0 停止时一起结束了；进程里没有发现凭据。**这些 server 可能连接了远程主机或执行了启动操作，R0 不知道它们做了什么。** 第二次运行在关闭前列出 server，可能也启动过一部分。
- **修改**：
  - 不再在 thread 开始前列出 MCP server。改为：从 `config/read` 读取 `config.toml` 里的 server 名称，从 `plugin/installed` 读取已启用的插件，整个插件关闭。这两个请求都不启动 server。模拟的 Codex 在共用 `~/.codex` 时会拒绝不带 thread 的列表请求，防止以后再这样做。
  - 列出和读取之间结束的进程算作已结束，不算无法读取。
  - 7 项检查和 166 个测试都通过（日志 `32-*`）。计划规定最多重试 2 次，你决定再运行 1 次，见第四次运行。
- **共用 `~/.codex` 的代价**：即使全部关闭，Codex 仍会加载你的设置、插件目录和全局说明；关闭是否完全有效，只能靠每次运行检查。`--codex-login separate` 没有这些问题。

**第四次真实运行：Codex，9 项全部通过（2026-12-01 23:30，你决定在计划的 2 次重试之外再运行 1 次）**

- **运行前**：Codex 在第三次运行后（22:05）自己更新到 0.173.0，第一次启动在版本检查处停下，没有启动 agent。重新生成并核对了 0.173.0 的接口文件，Codex 发给 C3Code 的消息没有变化，R0 的版本检查改为 0.173.0，见 [核对结果](results/CODEX-SCHEMA-CHECK.md) 第 7 节。
- **通过 9 项**：ChatGPT 订阅（pro）；就绪，MCP 协议 2025-06-18；只有 C3Code 的 5 个工具；`config.toml` 里的 13 个 server 都列为 `disabled` 且没有工具，17 个已启用的插件整个关闭，插件的 server 没有出现；设置生效，说明文件只有 `~/.codex/AGENTS.md`；没有开始一轮；`remoteControl` 是 `disabled`；文件里没有凭据（检查了 6 个运行期间改动的文件）；停止后没有剩下的进程；桥接程序没有出错。
- **没有再启动你的 MCP server**：C3Code 的进程组里只有 3 个进程（桥接程序、codex 和它的 zsh），第三次运行是 15 个。运行前后另外各记录了一次进程列表（`results/r0-runs/run4-*-ps.txt`）：运行期间没有新出现的 ssh、`node_repl` 或 Computer Use 进程。消失的那些都在运行前就已存在，属于其他 Codex 会话，不在 C3Code 的进程组里。
- `~/.codex/config.toml` 运行前后相同（SHA-1 `1fbadfe49d19`）。
- **已证明**：共用 `~/.codex` 时，可以不启动你的 MCP server 和插件就把它们关掉，并且只留下 C3Code 的工具。**还不能证明**：以后 Codex 更新或你改了设置，这些结果是否仍然成立，所以每次运行都要重新检查。

**Claude 第一次真实运行：没有通过（2026-12-01 23:39，使用现有登录，Claude Code 2.1.333，模型 `claude-opus-5-5`）**

- **运行前的改动**：查看 Claude Code 2.1.333 的程序文本，`strictMcpConfig`（`--strict-mcp-config`）不连接插件的 server，也不加载 claude.ai 的连接器。另外传入 `ENABLE_CLAUDEAI_MCP_SERVERS=false` 作为第二层保护，R0 检查它已传入。7 项检查和 166 个测试都通过（日志 `33-*`）。
- **结果**：桥接程序在启动 Claude Code 之前就出错了。它读取 SDK 版本时用了 `@anthropic-ai/claude-agent-sdk/package.json`，这个包没有导出这个路径。所以 Claude Code 没有启动，没有登录，也没有联网。通过的 3 项（没有开始一轮、文件里没有凭据、已停止）没有意义。运行前后的进程列表相同，没有新进程。
- **原因**：测试使用模拟 SDK，跳过了读取版本这段代码。
- **修改**：改为从 SDK 入口文件旁边读取 `package.json`；使用模拟 SDK 时也读取，测试会检查版本号。7 项检查和 166 个测试都通过（日志 `34-*`）。这是 Claude R0 的第 1 次失败，按计划可以在说明原因后重试，最多 2 次。

**Claude 第二次真实运行：8 项通过，1 项没有通过（2026-12-01 23:49，修复后的第 1 次重试）**

- **通过 8 项**：就绪，C3Code 的 MCP server 已连接（协议 2026-07-28）；只有 C3Code 的 5 个工具，没有其他 MCP server；内置工具设为空，`ENABLE_CLAUDEAI_MCP_SERVERS` 等环境变量已传入；没有开始一轮；C3Code 进程组里 2 个进程，没有凭据；运行期间改动的 4 个文件里没有凭据；停止后没有剩下的进程；桥接程序没有出错。`~/.claude/settings.json` 运行前后相同（SHA-1 `877b68021c63`）。运行期间没有新出现属于 C3Code 的 ssh 或 MCP 进程；之后出现的 2 个 ssh 进程在 R0 启动前就已开始，不在 C3Code 的进程组里。
- **没有通过：没有用上你的登录。** Claude Code 报告 `tokenSource: "none"`，没有订阅。你的登录在钥匙串里（服务 `Claude Code-credentials`，账号 `wiki`）。Claude Code 2.1.333 用环境变量 `USER` 作为钥匙串的账号名，R0 给 Claude Code 的环境里没有 `USER`，所以找不到。用 `claude auth status` 核对：同样的环境下显示未登录，只加上 `USER` 就显示用 claude.ai 登录（pro）。没有登录时 Claude Code 也能连接 MCP 并就绪，因为 R0 不发请求。
- **还发现**：Claude Code 给订阅用户报告套餐（`subscriptionType`），不报告 `tokenSource`。R0 原来要求 `tokenSource` 有值，登录修好后这一项也会失败。
- **修改**：
  - 使用现有登录时，桥接程序传入 `USER`（当前系统用户名）。
  - 现有登录的判断改为：`tokenSource` 是 `claude.ai`，或者没有 `tokenSource` 但有套餐；同时不能传入任何凭据。报告里记录套餐名称（不记录邮箱）。
  - 模拟 SDK 改得和 Claude Code 一致：没有 `USER` 就找不到现有登录；找到时只报告套餐。
  - 7 项检查和 166 个测试都通过（日志 `35-*`）。**还没有重新运行。** 计划的 2 次重试还剩 1 次。
**Claude 第三次真实运行：9 项全部通过（2026-12-02 00:00，修复后的第 2 次重试，已用完计划的重试次数）**

- **通过 9 项**：用你现有的登录（套餐 `Claude Pro`，没有传入任何凭据）；就绪，MCP 协议 2026-07-28；只有 C3Code 的 5 个工具，没有其他 MCP server；内置工具为空，环境变量已传入（含 `USER` 和 `ENABLE_CLAUDEAI_MCP_SERVERS`）；没有开始一轮；C3Code 进程组里 2 个进程，没有凭据；运行期间改动的 4 个文件里没有凭据；停止后没有剩下的进程；桥接程序没有出错。
- 运行前后的进程列表相同，没有新进程（`results/r0-runs/claude3-*-ps.txt`）。`~/.claude/settings.json` 运行前后相同（SHA-1 `877b68021c63`）。
- **R0 完成**：Codex（4.1 第四次运行）和 Claude 都已通过。

- **R1 前要注意**：即使 `settingSources: []`，Claude Code 仍列出了你的技能和插件命令（如 `deep-research`、`code-review`、`workflow-authoring`）以及内置的子 agent。内置工具为空时，agent 不能调用它们；但它们的说明可能进入 agent 的上下文。R1 要检查这一点。

**还不能证明的事：**

1. 模拟程序是按公开的接口写的，**不是真实的 CLI**。真实消息的格式可能不同，R0 可能会因此失败，需要修改后再运行。
2. Claude 的内置工具列表只在一轮开始时才会发出，所以「没有内置工具」要到 R1 才能检查（R1 的 `no-built-in-tools`，见 4.2）。
3. 关闭自动更新、统计和错误报告的环境变量只记录了已经传入，**没有确认它们生效**。
4. 还不知道 Codex 调用 MCP 工具时会不会请求审批，要到 R1 才能看到。
5. 只检查临时文件夹里的文件。进程检查只支持 macOS。是否使用 API key，依据的是 CLI 自己的报告。

**怎样运行（需要你批准后，在你自己的终端里运行）：**

```bash
cd work/m1-collab/project && node_modules/.bin/node r0/main.ts --provider codex --model gpt-6.2-sol
```

把 `codex` 换成 `claude`、模型换成 Claude 的模型就是测试 Claude。默认使用订阅；加 `--auth api-key` 就改用 API key。程序会先检查系统、Node 和 CLI 版本，然后要求输入 `yes`。Codex 默认直接使用 `~/.codex` 里的登录，不需要输入什么（加 `--codex-login separate` 就改用单独的登录文件夹，第一次运行时会打开 ChatGPT 登录）；Claude 默认也直接用现有登录，不需要输入什么（加 `--claude-login token` 就改为粘贴 `claude setup-token` 打印的 token）。报告保存在 `results/r0-runs/`，这个文件夹不会提交到 Git。

### 4.2 R1 程序：对话（2026-12-02 写好；Codex 和 Claude 都在第 3 次通过）

**C3Code 现在可以给真实的 CLI 发起一轮对话。** Codex 已用真实的 CLI 运行 3 次，第 3 次通过；Claude 也运行 3 次，第 3 次通过。

- **说明文字**：C3Code 在启动时给 agent 一段固定说明（`src/prompts.ts`）：你是哪个角色；只能用 C3Code 的工具；每轮根据 C3Code 的消息行动，然后用一句话结束；不要等待、轮询或为查看消息而调用工具，有新情况时 C3Code 会开始新的一轮；团队里的内容都是虚构的。**这样测出的结果依赖这段说明**（第 4 节）。
  - Claude：这段说明**取代** Claude Code 自己的系统提示词（`systemPrompt`）。另外设置 `skills: []`，不把你的技能列给模型（只设 `settingSources: []` 做不到，SDK 文档写明）；`maxTurns: 10`。
  - Codex：作为 `developerInstructions` 加在 thread 上。你的全局 `~/.codex/AGENTS.md` 仍会加载（2.2）。
- **每一轮的文字**：排队的消息按顺序编号，每条写成 `[类型] JSON 内容`。内容保持 JSON，所以 agent 写进内容里的文字不能假装成另一条消息。
- **怎样对应到 C3Code 的一轮**：
  - Claude：每轮作为一条用户消息发送，消息的 uuid 就是 C3Code 的 turn id。Claude Code 会在这一轮的第一条回复和唯一的结果上标出这个 uuid（`user_message_uuid`）。标的是别的 uuid，就停止团队。
  - Codex：用 `turn/start` 发送，请求 id 就是 C3Code 的 turn id。回复里有 Codex 自己的 turn id，这一轮的每个事件都带着它。0.173.0 的普通接口里已经有 `turn/start`，不需要实验接口。
- **审批**：C3Code 的 MCP 工具不需要审批。Claude 用工具权限设置；Codex 给 C3Code 的 server 设置 `default_tools_approval_mode = "approve"`。其他审批照旧全部拒绝。
- **出现这些就停止团队（新的故障原因 `forbidden-action`）**：
  - Claude：使用 C3Code 以外的工具或服务端工具（如网页搜索）、子 agent、hook、后台任务、插件安装、读取已保存的记忆。
  - Codex：运行命令、改文件、网页搜索、子 agent、动态工具、看图、生成图片、`sleep`、其他 MCP server 的工具、hook。
  - 列表以外的消息照旧按未知消息停止团队。
- **记录**：每轮记录结束方式、用时和用量。Claude 记录 token 用量、按 API 价格估算的费用和被拒绝的工具数；Codex 记录 token 用量。Claude 还记录一轮开始时模型能用的工具、MCP server、技能和插件（只记名称）。**不记录对话内容。**
- **R1 怎样运行**：用 R0 程序加 `--stage r1`。它给主 agent 发**一轮**虚构的目标：为一个虚构的笔记应用写一句宣传语，提出只有一个任务的计划，然后结束。计划不会被批准，所以不会启动其他 agent。R0 的检查全部保留（「没有开始一轮」除外），另外检查：
  - `one-turn-completed`：只发了一轮，开始了，并正常结束。
  - `used-c3code-tool`：用 `propose_plan` 提出了一个计划。
  - `nothing-else`：没有被拒绝的审批，没有故障。
  - `usage-recorded`：CLI 报告了这一轮的用量。
  - `no-built-in-tools`（只有 Claude）：一轮开始时，模型的工具只有 C3Code 的 5 个，MCP server 只有 C3Code 的，没有插件。技能数量只记录，不影响结果。
- **测试**：模拟的 Claude SDK 和 Codex 会真的通过 MCP 调用 `propose_plan`。新增 22 个测试，覆盖正常的一轮、Codex 先发事件后回复、运行命令、使用其他 server 的工具、hook、内置工具、一轮失败或达到上限、回复标错 uuid 等。反向检查：去掉 Codex 的免审批设置，或不传说明文字，R1 测试都会失败。7 项检查和 188 个测试都通过（日志 `36-*`，Node 26）。
- **只有真实运行才能知道**：
  - Codex 是否接受在 thread 上设置 `default_tools_approval_mode`。如果不接受，它会请求审批，C3Code 拒绝，工具调用失败，R1 不会通过。
  - 一轮中真实的 CLI 会发出哪些列表以外的消息（会让团队停止）。
  - Claude 一轮开始时报告的工具和技能列表。
  - agent 是否只调用一次工具，然后结束这一轮。
  - 一轮用掉多少套餐额度。

**怎样运行 R1（每次运行前都要你批准，会用到模型）：**

```bash
cd work/m1-collab/project && node_modules/.bin/node r0/main.ts --provider codex --model gpt-6.2-sol --stage r1
```

```bash
cd work/m1-collab/project && node_modules/.bin/node r0/main.ts --provider claude --model claude-opus-5-5 --stage r1
```

报告保存在 `results/r0-runs/r1-*.json`，不会提交到 Git。计划只安排 R1 共 2 次（每家 1 次），修复后最多各重试 2 次。

**运行记录：**

- **Codex 第 1 次（2026-12-02，codex-cli 0.173.0，gpt-6.2-sol，你的 ChatGPT Pro 登录）：12 项检查全部通过。**
  - 这一轮正常结束，用时 17 秒。agent 调用了一次 `propose_plan`，提出了一个计划，然后用一句话结束。出现的条目只有用户消息、2 条 agent 回复和 1 次 MCP 工具调用。
  - 用量：共 73,731 token（输入 73,543，其中缓存 43,136；输出 188；没有推理 token）。
  - 没有被拒绝的审批，没有故障。说明 Codex **接受**在 thread 上给 C3Code 的 server 设置免审批。
  - 你的 `~/.codex/config.toml` 运行前后一样。
  - **但检查进程时，C3Code 的进程组里有 9 个进程，不只是 bridge 和 Codex**：
    - `SkyComputerUseClient`（Codex Computer Use）。原因找到了：你的 config.toml 设置了 `notify`，Codex 每轮结束后运行这个程序，**并把这一轮的文字传给它**。它不是 Computer Use 的 MCP server（那个已关闭）。
    - `/bin/zsh` 4 个和 `tail`：Codex 的 `shell_snapshot` 功能会启动登录 shell 来记录环境变量，你的 shell 配置可能又启动了别的命令。R0 第 4 次也有 1 个 zsh。
    - `codex-code-mode-host`：`code_mode_host` 功能启动的辅助程序。
    - 这些进程的参数和环境变量里都没有找到 C3Code 的凭据，运行结束后都已退出。
  - **修改**：在你的 `~/.codex` 里运行时，C3Code 额外设置 `notify=[]`，并关掉 `shell_snapshot`、`computer_use`、`browser_use`、`in_app_browser` 这几个会启动其他程序的功能（只用 `-c`，不改 config.toml）。R0 和 R1 的 `settings-applied` 也检查这些设置。按这个检查，第 1 次运行不会通过。反向检查：去掉 `notify=[]`，4 个测试失败。第 2 次运行前还关掉了 `code_mode_host`，见下一条。
- **Codex 第 2 次（第 1 次重试，2026-12-02，同样的版本、模型和登录）：12 项检查有 11 项通过，`used-c3code-tool` 没有通过。**
  - 这次进程组里只有 bridge 和 Codex 2 个进程，说明上面的设置起了作用。`~/.codex/config.toml` 运行前后一样。
  - 这一轮正常结束，用时 27 秒，但 **agent 没有调用 `propose_plan`**：只有推理和 agent 回复，没有 MCP 工具调用。用量：共 98,044 token（输入 97,722，其中缓存 82,176；输出 322，其中推理 71）。
  - 这一轮里 Codex 发出了一条 `warning` 通知。C3Code 当时把它当作无害消息，没有记录内容。
  - **原因（推断）**：这次比第 1 次多关掉了 `code_mode_host`。Codex 里有这样一句提示：「Code Mode is unavailable because …; enable `features.code_mode_host` and install `codex-code-mode-host`」。第 1 次 `codex-code-mode-host` 在运行，工具调用成功；第 2 次它关掉了，模型就没有调用工具。所以这个模型调用 MCP 工具很可能要经过 Codex 的 code mode。
  - **已修改**：
    - 不再关掉 `code_mode_host`。`codex-code-mode-host` 是 Codex 自己的程序，在 Codex 的安装目录里。
    - 新的检查 `only-expected-programs`（R0 和 R1 都有）：进程组里只能有 bridge 的 Node、CLI 本身，以及 Codex 的 `codex-code-mode-host`。按这个检查，第 1 次运行（有 zsh、tail 和 SkyComputerUseClient）不会通过。
    - bridge 记录 Codex `warning` 通知的文字（这是 Codex 写的，不是 agent 写的，最多 300 个字符）。R1 的 `nothing-else` 要求一轮中没有 warning。
    - 新增 2 个测试。7 项检查和 190 个测试都通过（日志 `37-*`，Node 26）。
- **Codex 第 3 次（第 2 次重试，计划允许的最后一次，2026-12-02）：13 项检查全部通过。**
  - 这一轮正常结束，用时 15 秒。agent 调用了一次 `propose_plan`，提出一个计划，然后结束。出现的条目只有用户消息、agent 回复和 1 次 MCP 工具调用。没有 Codex 警告。
  - 用量：共 73,722 token（输入 73,535，其中缓存 57,984；输出 187；没有推理 token），和第 1 次差不多。
  - 进程组里只有 3 个进程：bridge 的 Node、Codex 和 `codex-code-mode-host`。没有 shell、`tail` 或 Computer Use 客户端。运行后新出现的进程都是系统、Chrome 和终端的，不属于 Codex。
  - 打开 `code_mode_host` 后工具调用又成功了，说明第 2 次失败确实是因为关掉了它。
  - `~/.codex/config.toml` 运行前后一样。
- **Claude 第 1 次（2026-12-02，Claude Code 2.1.333，SDK 0.3.333，claude-opus-5-5，你的 Claude Pro 登录）：14 项检查有 8 项通过。**
  - 登录、只有 C3Code 的 MCP 工具、设置、进程（只有 bridge 的 Node 和 Claude Code）、凭据、停止都通过。
  - **一轮还没开始，团队就停了**（`unknown-message`）。C3Code 发出这一轮的消息后，Claude Code 先回了一条 `command_lifecycle`，C3Code 不认识它。
  - 原因：C3Code 给每轮的消息设置了 uuid（就是 C3Code 的 turn id）。Claude Code 2.1.333 对带 uuid 的消息报告它在队列里的状态：`queued`、`started`，然后是 `completed`、`cancelled`、`discarded` 或 `refused` 之一。这种消息只写在 Claude Code 里，SDK 0.3.333 的类型里没有。正常开始的一轮，`completed` 在这一轮的结果之后才到。
  - 这一轮没有结果，CLI 没有报告用量。消息可能已经交给 Claude Code，不能确定模型有没有开始处理。
  - **已修改**（Claude 的适配器）：
    - 状态是 C3Code 这一轮的：`queued` 和 `completed` 不改变什么，`started` 表示这一轮开始；`cancelled` 和 `discarded` 让这一轮以 interrupted 结束，`refused` 以 failed 结束。
    - 状态是已经结束的一轮的：不改变什么（`completed` 本来就在结果之后到）。
    - 其他 uuid（Claude Code 自己排进队列的命令）：按 `unexpected-turn` 停止团队。带 `wakeup_source`（定时唤醒）：按 `forbidden-action` 停止团队。其他状态：按未知消息停止团队。
    - 模拟的 Claude SDK 在每轮前后也发这些消息。新增 4 个测试。反向检查：去掉这段处理，Claude 的 R1 测试失败。7 项检查和 194 个测试都通过（日志 `38-*`，Node 26）。
  - Claude Code 2.1.333 里还有几种 SDK 类型里没有的消息（如 `conversation_reset`、`transcript_mirror`、`autocompact_state`）。C3Code 仍把它们当未知消息，出现时会停止团队，到时再看。
- **Claude 第 2 次（第 1 次重试，2026-12-02）：14 项检查有 13 项通过，`no-built-in-tools` 没有通过。**
  - 这一轮本身完全正常：用时 10 秒，agent 调用一次 `propose_plan` 提出计划，然后结束。没有被拒绝的审批，没有故障。`command_lifecycle` 来了 3 条（queued、started、completed），都按上面的修改处理了。
  - 用量：输出 461 token（其中思考 87），按 API 价格估算约 0.03 美元（用的是你的 Pro 套餐，不另外收费）。
  - 一轮开始时模型的工具只有 C3Code 的 5 个，MCP server 只有 C3Code 的。进程只有 bridge 的 Node 和 Claude Code。
  - **没通过的原因**：Claude Code 报告了 4 个插件。它们不是你装的，是 Claude Code 2.1.333 **自带并默认打开**的（`@builtin`），`settingSources: []` 关不掉：
    - `cc-plugin-agents-md`：把 AGENTS.md 加进模型的说明（属于「模型输入」）。C3Code 不想要。
    - `cc-plugin-privacy`：只拒绝把登录账号的邮箱当作客户端身份发出去。这是安全检查，保留。
    - `cc-plugin-plugin-authoring`：提供一个写插件的技能。
    - `cc-plugin-verbs`：改等待时显示的动词。
  - 另外列出了 15 个 Claude Code 自带的技能。设置了 `skills: []`，模型应该看不到它们；这一项只记录，不影响结果。
  - **已修改**：
    - bridge 通过 SDK 的 `settings`（「flag settings」这一层，`settingSources: []` 时也会加载）设置 `enabledPlugins`，关掉 agents-md、plugin-authoring、verbs。还设置 `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1`，关掉 Claude Code 自带的技能。
    - `no-built-in-tools` 只允许 `cc-plugin-privacy`，列出其他插件的名字。
    - 模拟的 Claude SDK 会列出这 4 个插件，除非 settings 关掉了它们。新增 1 个测试。反向检查：去掉 bridge 的 `settings`，Claude 的 R1 测试失败。7 项检查和 195 个测试都通过（日志 `39-*`，Node 26）。
  - **只有真实运行才能知道**：Claude Code 是否按 flag settings 关掉自带插件（它的代码里是按 `enabledPlugins` 判断的），以及 `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS` 是否让技能列表变空。
- **Claude 第 3 次（第 2 次重试，计划允许的最后一次，2026-12-02）：14 项检查全部通过。**
  - 这一轮正常结束，用时 7 秒。agent 调用一次 `propose_plan` 提出计划，然后结束。消息只有 3 条 `command_lifecycle`、init、2 条 assistant、1 条工具结果、1 条用量限制通知和 1 个结果。
  - 用量：输出 308 token（没有思考），按 API 价格估算约 0.013 美元（用你的 Pro 套餐）。
  - **flag settings 起了作用**：一轮开始时插件只剩 `cc-plugin-privacy`。工具只有 C3Code 的 5 个，MCP server 只有 C3Code 的。
  - `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS` 也起了作用：技能从 15 个减到 1 个（`doctor`），它不受这个开关控制。设置了 `skills: []`，模型应该看不到它。只记录，不影响结果。
  - 进程只有 bridge 的 Node 和 Claude Code。运行后新出现的进程都属于系统、Chrome 和终端，不属于 Claude Code。

### 4.3 R2 程序：两种协作（2026-12-02 计划，同日写好，还没有真实运行）

**R2 要做的事**：同一个团队里同时用两个 CLI，走完一遍 4 节表格里的流程。每种组合运行 1 次：

| 组合 | 主 agent | worker（1 个任务） | 审阅者 |
| --- | --- | --- | --- |
| A：Claude 带 Codex | Claude | Codex | Claude（另一个会话） |
| B：Codex 带 Claude | Codex | Claude | Codex（另一个会话） |

审阅者用和 worker 不同的 CLI，这样每次运行两个 CLI 都当过两种角色。每次运行共 3 个 agent，没有超过 `MAX_AGENTS`。

**流程和预计的轮次**（C3Code 只在有消息时开始一轮，所以每一轮都对应一个事件）：

1. 主 agent 收到目标 → `propose_plan`（计划里有一个任务和一个审阅者），结束这一轮。
2. **你在终端里确认计划**：R2 程序显示计划，你输入 yes 批准，或输入 no 加一句说明来拒绝。程序不会替你批准。拒绝后主 agent 会收到通知并可以改计划，最多来回 2 次。
3. 主 agent 收到批准 → `assign_task`，C3Code 启动 worker。
4. worker 收到任务 → `ask_lead` 问一个问题，结束这一轮（不能等待或反复查询）。
5. 主 agent 收到问题 → `answer_question`。如果它改用 `ask_user`，R2 程序会在终端里请你回答。
6. worker 收到回答 → `submit_result`。
7. 主 agent 收到结果 → `start_review`，C3Code 启动审阅者。
8. 审阅者收到请求 → `submit_review`。
9. 主 agent 收到审阅结果 → 用一句话结束。然后 R2 程序停止团队。

大约 8 轮：主 agent 5 轮，worker 2 轮，审阅者 1 轮。目标是虚构的（例如为虚构的笔记应用写一句宣传语），并在目标里要求 worker **先问一个问题再提交**，这样提问和回答一定会出现。和 R1 一样，**结果依赖 C3Code 给的说明和目标文字**。

**怎样算通过**（对应第 5 节）：

- `flow-completed`：上面的事件按顺序都出现：计划提出、你批准、任务分配、提问、回答、结果、审阅开始、审阅提交，主 agent 的最后一轮正常结束。
- `turns-ok`：每一轮都正常结束，没有暂停的 agent，没有故障，没有被拒绝的审批，没有 Codex 警告。
- `no-polling`：两轮之间没有任何工具调用（C3Code 会拒绝，并记下来）。一轮里没有重复相同的调用，每轮最多 3 次工具调用。
- `roles`：每个 agent 一开始只看到自己角色的工具（worker 是 `ask_lead`、`submit_result`；审阅者是 `submit_review`）。Claude 的每个 agent 开始一轮时只有 C3Code 的工具，插件只有 `cc-plugin-privacy`。
- `no-duplicates`：一个任务只有一个 worker；每条消息只送达一次，没有「未送出」或「不确定」的消息；只有一个结果和一个审阅。
- `processes`：每个 agent 的进程组里只有预期的程序；停止后每个 agent 都找不到还在运行的进程。
- `credentials`：命令行、环境变量和文件里都没有凭据（和 R0 一样检查工作目录，以及运行期间 `~/.codex`、`~/.claude` 里改过的文件）。
- `usage-recorded`：每一轮都有用量记录，并算出总的 token 和估算费用。

**要写的代码**：

1. 把 R0 程序里能共用的部分（启动 bridge 的设置、检查进程、检查文件、每个 agent 的检查）拆出来，让 R0、R1、R2 共用。
2. 同一个 CLI 可能有两个 agent（例如 Claude 的主 agent 和审阅者），所以每个 agent 的 bridge 要写各自的报告。
3. C3Code 的 MCP server 记录每次工具调用：哪个 agent、哪个工具、是否在一轮里、是否被拒绝。不记录参数内容。
4. R2 程序：同时配置两个 CLI；在终端里请你确认计划（以及回答升级给你的问题）；等待流程走完或达到上限；停止团队；运行检查。
5. 模拟的 Claude SDK 和 Codex 按收到的消息类型扮演三种角色，让整个 R2 能先用模拟程序测完。还要测失败的情况：两轮之间调用工具、worker 不提问、重复调用等。
6. 入口：`r0/main.ts --stage r2 --lead claude|codex`，和 R1 一样先显示版本和登录方式，请你确认后才运行。

**上限**：每次运行最多 20 分钟；主 agent 最多 8 轮，其他 agent 最多 4 轮；Claude 每个 agent 的 `maxBudgetUsd` 仍是 0.5。超过任何一项就停止团队，记为不通过。

**估计用量**：按 R1 的数字，Codex 每轮约 7 万 token（大部分是缓存），Claude 每轮按 API 价格约 0.01–0.03 美元。每次运行大约 8 轮。两种组合都用你的订阅，不另外收费，但会占用套餐额度。

**只有真实运行才能知道**：

- 同一个会话的第二轮及以后能否正常进行（R1 每个 agent 只运行一轮）。
- agent 在需要等待时会不会结束这一轮，而不是反复调用工具。
- Codex 和 Claude 当 worker、审阅者时会不会按要求先提问、再提交。
- 主 agent 会不会用 `answer_question` 回答，而不是交给你（`ask_user`）。

**次数**：按第 4 节，R2 每种组合 1 次；R2–R4 加起来最多重试 2 次。每次运行前都要你批准。

#### R2 已写好的程序（2026-12-02）

上面「要写的代码」6 项都已完成，只用模拟程序测过，**还没有用真实 CLI 运行**：

| 项 | 文件 | 做了什么 |
| --- | --- | --- |
| 1 共用 | `r0/shared.ts`、`r0/clis.ts`、`r0/r0.ts` | 小工具和 CLI 版本检查拆出来共用；`evaluate` 按角色检查工具，团队里的 agent 只做每个 agent 自己的检查（登录、工具、设置、进程、停止），轮次和用量改由团队检查 |
| 2 各自的报告 | `agents/common.ts` | 报告路径里的 `{launch}` 换成这次启动的 id，同一个 CLI 的两个 agent 不会互相覆盖 |
| 3 记录工具调用 | `src/http.ts` | 每次调用记下 agent、启动 id、命令、当时的轮次（没有轮次就是空）、接受或拒绝和原因，以及参数的短哈希（只用来找重复调用，不写进报告） |
| 4 R2 程序 | `r0/r2.ts` | 同时配置两个 CLI；等计划时在终端请你决定，有升级给你的问题时请你回答；每 2 秒检查一次所有 agent 的进程；流程走完（主 agent 处理完审阅结果的那一轮结束）或碰到上限就停止团队，再检查每个 agent 的进程都已退出。你回答所用的时间不算进 20 分钟 |
| 5 模拟程序 | `test/fixtures/fake-role.ts` 和两个模拟 CLI | 按收到的消息类型扮演主 agent、worker、审阅者；`fake-r2-poll` 让 worker 在最后一轮结束后再调用一次工具，`fake-r2-no-question` 让 worker 不提问就提交 |
| 6 入口 | `r0/main.ts`、`r0/r2-main.ts` | `node r0/main.ts --stage r2 --lead claude\|codex --claude-model <id> --codex-model <id>`；先检查系统、Node 和两个 CLI 的版本，显示组合、登录方式和上限，你输入 yes 才开始 |

报告写到 `results/r0-runs/r2-<主 agent>-<时间>.json`（不进 git）。检查项：每个 agent 的检查前面加上 agent 的 id（如 `w-tagline/only-c3code-tools`），另有团队的 `flow-completed`、`turns-ok`、`no-polling`、`no-duplicates`、`no-secrets-in-files`、`usage-recorded`。用量按 agent 列出：Codex 报告的是整个会话的累计 token，取最后一条；Claude 的估算费用按轮列出。

**模拟测试**（`test/r2.test.ts`，10 个）：两种组合都全部通过（主 agent 5 轮、worker 2 轮、审阅者 1 轮，7 次工具调用都在轮次里）；worker 在两轮之间调用工具时 `no-polling` 不通过，C3Code 拒绝了这次调用并记了下来；worker 不提问时 `flow-completed` 不通过；你拒绝计划时程序不会替你批准，主 agent 不改计划就在时间上限停止。把 MCP server 记录被拒绝调用的那一行去掉后，对应的测试会失败。七项检查（`results/40-node26-*.log`）都通过，共 205 个测试。

**还要注意**：模拟的主 agent 收到拒绝后不会改计划，所以「拒绝后再改」只有真实运行才能看到。

#### R2 真实运行记录

**组合 A 第 1 次（2026-12-02 08:21 UTC，lead Claude `claude-opus-5-5`，worker Codex `gpt-6.2-sol`，reviewer Claude）：没有通过。** 报告 `results/r0-runs/r2-claude-2026-12-02T08-21-33-510Z.json`，运行前后的进程列表 `r2-a1-before-ps.txt`、`r2-a1-after-ps.txt`。

- 通过的：流程按顺序走完（计划提出、你批准、分配、worker 问一个问题、主 agent 自己用 `answer_question` 回答、提交、审阅、主 agent 最后一轮正常结束）；轮次是主 agent 5、worker 2、审阅者 1，和计划的一样；两轮之间没有任何工具调用；没有重复的 agent、消息、结果或审阅；三个 agent 的登录、工具、插件（只有 `cc-plugin-privacy`）、设置、程序、凭据和停止都通过；运行后没有找到 C3Code 启动的进程。
- **没通过的是 `no-polling`**：9 次工具调用里有 2 次被 C3Code 拒绝，理由是「this request id was already used for something else」。主 agent 的 `assign_task` 用了它上一次 `propose_plan` 的 `requestId`，Codex worker 的 `submit_result` 用了它上一次 `ask_lead` 的 `requestId`。两次都马上换了新的 id 重试并被接受。检查把「同一轮里内容相同的调用」算作重复，所以这两次重试让检查不通过。
- **原因**：工具说明里的 `requestId` 只有格式限制，没有说明用途，没有告诉 agent 每个新操作都要用新的 id、只有重试同一个调用时才重复使用。两个 CLI 都出现了这个问题，所以是 C3Code 工具说明的问题，不是某个 CLI 的问题。C3Code 拒绝了重复的 id，没有出现重复执行。
- **用量**：主 agent 输出 1240 token，Claude 估算费用累计 0.065 美元（按 API 价格）；审阅者 483 token，0.026 美元；Codex worker 会话累计 149,017 token。Claude 报告的费用是整个会话的累计值，不是每一轮的，R2 程序的报告文字已改为「累计」。
- 这一次算作失败，不能被后面的重试抵消。

**第 1 次之后的修改（2026-12-02）**：`src/http.ts` 里每个 agent 工具的 `requestId` 都加了说明：每个新操作自己编一个新的 id（后面的轮次也一样），只有重试完全相同的调用时才再用同一个 id，这样不会执行两次。新测试从 `tools/list` 读出每个工具的这条说明（两个 MCP 版本都测）；去掉说明后测试会失败。七项检查（`results/41-node26-*.log`）都通过，共 207 个测试。检查标准没有改。

**组合 A 第 2 次（2026-12-02 08:43–08:46 UTC，重试第 1 次，模型同上）：没有通过，原因在 C3Code 之外。** 报告 `results/r0-runs/r2-claude-2026-12-02T08-46-43-843Z.json`，进程列表 `r2-a2-before-ps.txt`、`r2-a2-after-ps.txt`。

- 主 agent 的第一轮就失败了：Claude Code 在 174 秒里发出 10 条 `system/api_retry`（重试 Anthropic API），然后以 `is_error: true` 结束这一轮，0 token，费用 0。这期间 Claude Code 只连着 C3Code 的 MCP server，没有连着 Anthropic（重试之间的等待）。
- C3Code 的处理是对的：这一轮记为失败，主 agent 暂停，R2 程序停止团队。主 agent 的登录、工具、插件、设置、程序、凭据和停止检查都通过，运行后没有 C3Code 启动的进程（列表里的 Claude 2.1.334 和 Codex app-server 是你自己的桌面 app）。
- 没有提出计划，所以 `requestId` 的修改**还没有被真实运行验证**。
- status.claude.com 在这段时间没有列出任何事故（只列出了 01:00–04:30 UTC 购买额度到账延迟，与此无关）。可能是没有公布的短时错误、订阅的用量限制或本机网络问题。bridge 只记了消息类型的数量，没有记重试的 HTTP 状态和错误文字，所以**不能确定是哪一种**。
- 按第 4 节这一次也算失败。R2–R4 的 2 次重试已经用掉 1 次。

**第 2 次之后的修改（2026-12-02，只加记录，不改运行方式）**：Claude 的 bridge 现在记下每次 `api_retry` 的次数、HTTP 状态、错误类型和等待时间（最多 50 条），出错的一轮记下 Claude Code 自己的错误文字（最多 300 个字符），以及回复上的错误类型。R2 的 `turns-ok` 会显示这些，例如 `API errors: lead: 2 retries (529 overloaded), errors "API Error: 529 Overloaded"`。用新的模拟模式 `fake-turn-api-retry` 测过；去掉记录后对应的 2 个测试会失败。七项检查（`results/42-node26-*.log`）都通过，共 209 个测试。

**组合 A 第 3 次（2026-12-02 09:08–09:12 UTC，重试第 2 次，模型同上）：没有通过，原因是网络连不上 Anthropic。** 报告 `results/r0-runs/r2-claude-2026-12-02T09-12-18-710Z.json`，进程列表 `r2-a3-before-ps.txt`、`r2-a3-after-ps.txt`。

- 和第 2 次一样，主 agent 的第一轮在 Claude Code 重试 10 次后失败。这次记下了原因：10 次重试都没有 HTTP 状态（错误类型 `unknown`），Claude Code 的错误文字是「API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)」，也就是连接被拒绝，请求没有到达 Anthropic。
- 同一时间在你的终端里检查：shell 里设置了代理变量（`HTTPS_PROXY` 等），但用这些代理访问 `https://api.anthropic.com` 也失败（`SSL_ERROR_SYSCALL`，HTTP 000）。所以**这时这台电脑整体连不上 Anthropic API**，不只是 C3Code 启动的 CLI。第 1 次（08:20 UTC）同样的设置能连上。
- 另外：bridge 给 CLI 的环境变量只有 `PATH`、`HOME`、`TMPDIR`、`USER` 和 C3Code 自己的几项，**不传代理变量**。如果你的网络只能通过 shell 里的代理访问 Anthropic，C3Code 启动的 CLI 就会直接连接并被拒绝。第 1 次能通过，说明当时不需要这些变量（可能是系统级的代理或 VPN）。是否要传代理变量（代理地址里可能带账号密码）由你决定。
- C3Code 的处理是对的：这一轮记为失败，主 agent 暂停，团队停止，进程都已退出，其余主 agent 检查都通过。
- 按第 4 节这一次也算失败。**R2–R4 的 2 次重试已经全部用完。** 第 2、3 次都没有到达模型，所以 `requestId` 的修改仍然没有被真实运行验证。是否再运行、这两次怎么算，由你决定。

**你的决定（2026-12-02）**：第 2、3 次记为网络故障（请求没有到达 Anthropic），不算 C3Code 的失败，也不再占用重试次数；第 1 次仍然算失败。网络恢复后再运行组合 A 一次。

**网络检查（2026-12-02 09:2x UTC）**：在你的终端里，通过 shell 的代理访问 `https://api.anthropic.com` 已经可以（HTTP 401，没有登录时应该是这样）；不用代理直接连接仍然马上被拒绝。C3Code 启动的 CLI 拿不到代理变量，会直接连接，所以现在照原样再运行还会失败。第 1 次（08:20 UTC）时直接连接是通的。

**修改：把代理变量传给 CLI（2026-12-02，你选择的做法）**：打开系统 VPN 后，直接连接仍然被拒绝，你决定让 bridge 传代理变量。

- 新文件 `src/proxy.ts`：从 C3Code 自己的环境里取 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY`（大小写两种写法），Supervisor 传给 bridge，bridge 再传给 CLI。没有设置代理时什么都不传。
- 只要传了代理，`NO_PROXY` 和 `no_proxy` 里就一定加上 `127.0.0.1`、`localhost`、`::1`（保留你原来的条目），这样 CLI 连 C3Code 的 MCP server 时不会经过代理，C3Code 的凭据也不会发给代理。
- 报告只记代理变量的名字、`NO_PROXY` 里有没有本机地址、代理地址里有没有账号密码，不记地址本身。`settings-applied` 在传了代理但 `NO_PROXY` 里没有本机地址时不通过。
- **要注意**：如果你的代理地址里带账号密码，它现在会出现在 CLI 的环境变量里，和你在 shell 里运行 Claude Code 时一样。检查不会因此不通过，但报告会写出 `address holds a login: true`。
- 测试：`test/proxy.test.ts`（4 个）和 R2 的一个模拟运行（代理地址里带密码，检查两个 CLI 都拿到了代理变量、本机地址在 `NO_PROXY` 里、报告里没有地址和密码）。去掉加本机地址的那一步，或者 Supervisor 不传代理变量，这个测试都会失败。七项检查（`results/43-node26-*.log`）都通过，共 214 个测试。
- R0 和 R1 是在没有传代理时通过的，这个修改没有重新运行它们。

**组合 A 第 4 次（2026-12-02 09:40–09:44 UTC，你允许的那 1 次，模型同上，传了代理变量）：全部通过。** 报告 `results/r0-runs/r2-claude-2026-12-02T09-44-29-134Z.json`，进程列表 `r2-a4-before-ps.txt`、`r2-a4-after-ps.txt`。

- `flow-completed`：计划提出 1 次、你批准、分配、worker 问一个问题、主 agent 自己用 `answer_question` 回答、提交、审阅、主 agent 最后一轮正常结束。
- `turns-ok`：主 agent 5 轮、worker 2 轮、审阅者 1 轮，都正常结束；没有故障、暂停、CLI 警告或 API 错误。
- `no-polling`：7 次工具调用，都在轮次里，全部被接受，**没有重复使用 `requestId`**（第 1 次的问题这次没有出现）；没有一轮超过 3 次调用。
- `no-duplicates`、`no-secrets-in-files`、`usage-recorded` 通过；三个 agent 的登录、工具（各自只看到自己角色的工具）、插件（只有 `cc-plugin-privacy`）、设置、程序、凭据和停止检查都通过；运行后没有找到 C3Code 启动的进程。
- 代理：三个 agent 都拿到了 6 个代理变量，`NO_PROXY` 里有本机地址，代理地址里没有账号密码。
- 用量：主 agent 输出 841 token，Claude 估算费用累计 0.055 美元；审阅者 375 token，0.023 美元（都按 API 价格）；Codex worker 会话累计 163,131 token。
- 只运行了 1 次，**不能说明以后一直稳定**（第 5 节）。按第 5 节，组合 A 的 R2 通过 1 次；组合 B 的 R2 还没有运行。

**组合 B 第 1 次（2026-12-02 09:46–09:47 UTC，lead Codex `gpt-6.2-sol`，worker Claude `claude-opus-5-5`，reviewer Codex，传了代理变量）：没有通过，Codex 主 agent 没有启动成功。** 报告 `results/r0-runs/r2-codex-2026-12-02T09-47-20-553Z.json`，进程列表 `r2-b1-before-ps.txt`、`r2-b1-after-ps.txt`。

- Codex app-server 回应了 `initialize`，但下一个请求 `account/read`（读登录信息）返回 `-32603: workspace routing discovery timed out`，也就是 Codex 自己查询 ChatGPT 工作区时超时。C3Code 还没有建立会话、连接 MCP 或发送任何一轮，模型没有被使用。
- C3Code 的处理是对的：记为 `mcp-not-connected` 故障，消息没有发出（`unsent`），团队停止，Codex 正常退出（退出码 0），运行后没有 C3Code 启动的进程。
- 3 分钟前组合 A 的 Codex worker 用同样的设置（包括代理变量）通过了这一步，所以更可能是 Codex 后端或网络的一时问题，但**不能确定**：bridge 只记了这条错误。
- 按第 4 节这一次算失败。重试次数和是否把它算作网络问题，由你决定。
- **你的决定（2026-12-02）**：记为网络问题（Codex 后端超时，没有到达模型），不占用重试次数，再运行组合 B 一次。

**组合 B 第 2 次（2026-12-02 11:36–11:37 UTC，模型和设置同上）：没有通过，和第 1 次一样。** 报告 `results/r0-runs/r2-codex-2026-12-02T11-37-40-558Z.json`，进程列表 `r2-b2-before-ps.txt`、`r2-b2-after-ps.txt`。

- Codex 的 `account/read` 返回 `-32603: workspace routing discovery failed`（第 1 次是 timed out）。同样没有建立会话，模型没有被使用；C3Code 记为 `mcp-not-connected`，团队停止，Codex 正常退出，没有残留进程。
- Codex 当主 agent 时这一步连续失败 2 次，而组合 A 第 4 次里 Codex 当 worker 时（同样传了代理变量）通过了。所以**不太像偶然的网络问题**，但原因还不知道：bridge 只记了这条错误，没有记 Codex 自己的错误输出。
- 按第 4 节这一次算失败。

**第 2 次之后的修改（2026-12-02，只加记录）**：Codex 的 bridge 现在保留 Codex stderr 里含 error、warning、failed、timed out 的行（去掉颜色码，最多 20 行，每行 300 个字符），并隐藏看起来像凭据的部分（`Bearer …`、`sk-…` 等前缀、JWT、网址里的 `token=` 等参数）。其他行只计字节数。`bridge-no-errors` 会显示这些行。用模拟模式 `fake-account-error` 测过；去掉隐藏 `token=` 的规则后测试会失败。七项检查（`results/44-node26-*.log`）都通过，共 215 个测试。接着用 Codex 的 R0（不发提示词，不用模型）看 `account/read` 失败的原因。

**Codex R0（2026-12-02 11:47–11:48 UTC，`gpt-6.2-sol`，现有登录，传了代理变量）：没有通过，重现了组合 B 的问题。** 报告 `results/r0-runs/codex-2026-12-02T11-48-44-523Z.json`，进程列表 `r0-codex5-before-ps.txt`、`r0-codex5-after-ps.txt`。

- `account/read` 又返回 `workspace routing discovery failed`。新记下的 Codex 错误输出是 `ERROR codex_models_manager::manager: failed to refresh available models: request timed out`。所以问题和 Codex 当不当主 agent 无关，是 Codex 访问 OpenAI 时超时。
- `no-turn`、进程、程序、凭据和停止检查都通过；没有发提示词，没有用模型。
- 同一时间在你的终端里通过 shell 的代理访问：`chatgpt.com` 5.2 秒返回 HTTP 404，`api.openai.com` 3.0 秒返回 HTTP 401（没有登录时都是正常结果）。网络是通的，但每个请求要 3–5 秒。
- **推测**（没有证实）：Codex 启动时的某些请求超时比这个代理的延迟短。组合 A 第 4 次（09:40）时 Codex 通过了这一步，那时代理可能更快。C3Code 没法改 Codex 的超时。

**换线路后的 Codex R0（2026-12-02 12:50–12:52 UTC，同样设置）：没有通过，但走得更远。** 报告 `results/r0-runs/codex-2026-12-02T12-52-30-923Z.json`，进程列表 `r0-codex6-before-ps.txt`、`r0-codex6-after-ps.txt`。

- 运行前测的新线路：`chatgpt.com` 11.9 秒（之前 5.2 秒），`api.openai.com` 3.7 秒，`api.anthropic.com` 1.5 秒。你决定照样运行。
- 这次 `account/read`（ChatGPT 登录，Pro 套餐）和 `config/read` 都成功了，卡在下一步 `plugin/installed`：**bridge 自己等了 20 秒没有回应就放弃了**（每个请求的上限是 20 秒）。Codex 的错误输出仍然是 `failed to refresh available models: request timed out`。
- `no-turn`、进程、程序、凭据和停止检查都通过；没有用模型。
- 结论：Codex 启动时要访问 OpenAI 的几个接口，慢线路下 Codex 自己的超时和 bridge 的 20 秒上限都可能被触发。

**和 T3 Code、Orca 对比后的修改（2026-12-02）。** 你指出同一台机器上 T3 Code 和 Orca 用 Codex 不会超时，于是对比了 `work/reference` 里它们的源码：

- T3 Code 启动时只发 `initialize` → `config/read` → `thread/start`，不调 `account/read` 和 `plugin/installed`，并把整个进程环境传给 Codex。
- Orca 启动时只等 `config/read`（最多 2–3 秒，超时用默认值）；`account/read` 放在后台，不设超时，失败也不影响启动。
- 我们一个接一个等 `account/read`、`config/read`、`plugin/installed`，任何一步超时启动就失败；环境变量只给白名单。三次失败都卡在 `account/read` 或 `plugin/installed`。

已做的修改：

1. bridge 等每个 Codex 请求的上限从 20 秒改成 60 秒（这些请求都在启动阶段）；R0 和 R2 等 agent 就绪的总上限从 60 秒改成 3 分钟。新测试让模拟的 `plugin/installed` 用 21 秒：改回 20 秒时失败，现在通过。
2. 按你的决定，除了代理地址，再传和代理有关的设置（只要设置了就照原样传，报告只记名字）：证书 `SSL_CERT_FILE`、`SSL_CERT_DIR`、`CODEX_CA_CERTIFICATE`、`NODE_EXTRA_CA_CERTS`、`CLAUDE_CODE_CERT_STORE`，代理用法 `NODE_USE_ENV_PROXY`、`CLAUDE_CODE_PROXY_RESOLVES_HOSTS`，语言 `LANG`、`LC_ALL`、`LC_CTYPE`。这些名字是从 Codex 0.173.0 和 Claude Code 2.1.333 程序里的字符串查到的。故意不传：Claude Code 自己的代理地址（`CLAUDE_CODE_HTTP(S)_PROXY`，不确定它们是否让 loopback 绕开代理）、客户端证书和密码、会运行命令的代理登录助手。`USER` 也不传：Claude 用 API key 时，它会让 Claude Code 找到你的订阅登录。
3. 还没改：把 `account/read` 和 `plugin/installed` 移出启动路径（像 Orca 那样后台读账号，从 `config/read` 读插件）。先看这次 R0 的结果再决定。

检查：Node 26 下 7 项全部通过，217 个测试，日志 `results/45-node26-*.log`。

**修改后的 Codex R0（2026-12-03 01:11 UTC，同样的模型和登录）：通过，10 项检查全部 PASS。** 报告 `results/r0-runs/codex-2026-12-03T01-11-08-976Z.json`，进程列表 `r0-codex7-before-ps.txt`、`r0-codex7-after-ps.txt`。

- 启动的每一步都有回应：`account/read`（ChatGPT，Pro）、`config/read`、`plugin/installed`、`thread/start`、`mcpServerStatus/list`。从服务启动到报告写完大约 7 秒，远低于新的上限。
- 这次没有 `failed to refresh available models` 错误。
- 新加的变量里，你的 shell 只设置了 `LANG`，没有设置任何证书变量。所以和上一次相比，Codex 拿到的环境只多了 `LANG`。
- **不能说是哪项修改让它通过的**：启动只用了几秒，20 秒和 60 秒的上限都没碰到；`LANG` 不太可能影响网络。更可能是这时的线路比 12:50 快。60 秒上限和多传的变量留着，线路再慢时有用。
- Codex 停止时的错误输出有一行：`fail to delete session: unexpected server response: DELETE returned HTTP 401`。原因是 C3Code 停止 agent 时先收回了它的令牌，Codex 关闭时再去删 MCP 会话就被拒绝了。不影响检查，以后可以让停止顺序反过来，或者允许用已收回的令牌删除会话。
- 运行后还在的两个 Codex 进程（88938、92271）运行前就在，是你自己的 Codex 后台进程。

**组合 B 第 3 次（2026-12-03 01:20–01:22 UTC，lead Codex、worker Claude、审阅者 Codex）：通过，全部检查 PASS。** 报告 `results/r0-runs/r2-codex-2026-12-03T01-22-36-754Z.json`，进程列表 `r2-b3-before-ps.txt`、`r2-b3-after-ps.txt`。

- 设置和组合 A 第 4 次相同，另外加了这一节的修改：bridge 每个请求的上限 60 秒，就绪总上限 3 分钟，多传了 `LANG`。
- 你批准了第 1 版计划（1 个任务，worker 是 Claude，审阅者是 Codex）。lead 自己回答了 worker 的问题，没有转给你。
- 7 次工具调用全部被接受，顺序是 ProposePlan、AssignTask、AskLead、AnswerQuestion、SubmitResult、StartReview、SubmitReview。轮次：lead 5、worker 2、审阅者 1，都在上限内；没有 API 错误，没有轮次外的调用。
- 用量：lead（Codex）256,986 token，审阅者（Codex）74,044 token，worker（Claude）输出 412 token，按 API 价格估算 $0.028。
- lead 的 Codex 仍然输出了 `failed to refresh available models: request timed out`，但没有影响启动。审阅者停止时有一行 `DELETE returned HTTP 401`，原因见上一条 R0 记录。
- 运行后没有留下这次运行的进程。
- **R2 两个组合都已通过**：组合 A 第 4 次、组合 B 第 3 次。

**改为使用你的 shell 环境（2026-12-03，你决定和 Orca 一样）。** 之前两个 CLI 只拿到白名单里的变量（PATH、HOME、TMPDIR、代理等）。现在：

- **来源**：照 Orca 的做法，R0 和 R2 开始时运行一次你的登录 shell（`$SHELL -ilc`，用 `env -0` 读出变量），最多等 5 秒；读不到时用当前终端的环境，并在终端里说明用的是哪一个。启动文件打印的内容会被忽略。
- **照原样传**：其余变量都传给 bridge 和 CLI，包括 PATH、语言、证书和代理设置。代理变量仍然加上 loopback 到 `NO_PROXY`。
- **去掉的三类**（`src/shellEnv.ts`）：
  1. 上层 agent 会话的标记，用的是 Orca 的列表（`CLAUDECODE`、`CLAUDE_CODE_SESSION_ID`、`CODEX_THREAD_ID` 等）。
  2. 决定用哪个登录、哪个服务的变量，C3Code 每次启动时自己设：`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL`、`CLAUDE_CODE_OAUTH_TOKEN`、`CLAUDE_CONFIG_DIR`、`CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY`、`OPENAI_API_KEY`、`OPENAI_BASE_URL`、`CODEX_API_KEY`、`CODEX_HOME`，以及 Claude Code 自己的代理地址 `CLAUDE_CODE_HTTP(S)_PROXY`。
  3. C3Code 自己的变量（`C3_` 开头）。
- **C3Code 仍然自己设**：Codex 的 `HOME`（用 API key 时）、`CODEX_HOME`、`TMPDIR`；Claude 的 `TMPDIR`、`HOME` 以及 `DISABLE_*` 等设置。用 API key 跑 Claude 时还去掉 `USER` 和 `LOGNAME`，因为 Claude Code 会按 `USER` 去钥匙串里找登录。
- **报告**：新增 `environment`，记录来源、变量个数和被去掉的变量名。每个 bridge 记下自己去掉的变量名（`envRemoved`）。只记名字，不记值，因为值里可能有你自己的密钥。
- **检查**：Codex 的 `uses-expected-login` 新增一条，`OPENAI_API_KEY`、`CODEX_API_KEY`、`OPENAI_BASE_URL` 都不能传给 Codex（Claude 原来就会检查 `ANTHROPIC_API_KEY`）。
- **测试**：新增 `test/shellEnv.test.ts`，覆盖读取成功、启动文件有输出、失败、超时，以及去掉哪些变量；R2 新增一个模拟运行：shell 环境里有你自己的 OpenAI 和 Anthropic key、上层会话标记和别的配置目录，两个 CLI 都拿不到，报告里也没有它们的值。让 Supervisor 不去掉这些变量时，这个测试会失败。七项检查（`results/46-node26-*.log`）都通过，共 223 个测试。
- **风险**：你 shell 里的其他密钥（比如 GitHub token）现在也会传给 CLI。现在的 agent 没有 shell 和读文件工具，读不到环境变量；以后给 agent 开放 shell 前，要重新决定是否按名字去掉密钥（DeepSeek superagent 去掉名字里含 KEY、PASSWORD、SECRET、TOKEN 的变量）。**已决定（2026-12-03）**：和 Orca、T3 Code 一样全部传入，不按名字过滤，见 [v0.1-plan.md](../../v0.1-plan.md) 决定 1。
- **还没有用真实 CLI 验证。**














### 4.4 R3 程序：停止和恢复（2026-12-03 设计）

**你的决定（2026-12-03）：** 停止或重启后，你确认继续时，**为每个要继续的 agent 开一个新会话**，第一条消息说明发生了什么，并附上团队到目前为止的状态。不恢复 CLI 原来的会话，所以仍然不往 `~/.claude` 和 `~/.codex` 写会话文件。代价是 agent 看不到原来对话里的细节。模拟 agent（`sim-a`、`sim-b`）仍然恢复原来的会话，M1 模拟测试不变。

**一次运行的顺序**（每个组合 1 次，和 R2 用同一个目标）：

1. 和 R2 一样：lead 提计划，你批准，lead 派任务，worker 提问。
2. **重复请求**：
   - 你批准计划的请求，R3 用同一个 id 再发一次，应该返回同样的结果，不产生新记录。
   - worker 的 `ask_lead` 被接受后，R3 用 worker 的凭据把这次调用原样再发一次，应该返回同一个问题 id，不产生第二个问题。
   - 再用同一个 id 发一句不同的话，应该被拒绝（"already used"）。
   - 这几次调用是 R3 发的，不算 agent 轮询。
3. **工作中停止**：lead 回答问题后，worker 开始处理答案的那一轮时，R3 替你停止团队。之后检查：
   - 团队是“已停止”，每次启动的进程都找不到了；
   - 等 5 秒，没有任何东西自己启动或发出；
   - 被停止的 lead 和 worker 的凭据会被拒绝（HTTP 401）。
4. **你确认后继续（第 1 次）**：终端里问你，你输入 yes 后才继续。lead 和 worker 用新会话重新启动，worker 交结果，lead 发起审阅。
5. **服务器重启**：审阅者开始第一轮时，R3 用 SIGKILL 杀掉 C3Code 服务器。为此 R3 把服务器放在单独的进程里运行，像 M1 模拟测试那样。bridge 发现服务器没了会自己退出，并停止 CLI。用同一个数据库启动新服务器后，检查：
   - 团队是“已中断”，没有确认的 agent 是“无法确认”；
   - 等 5 秒，没有任何东西自己启动或发出；
   - R3 请服务器重新检查进程，之后变成“已中断”；
   - 旧凭据会被拒绝。
6. **你确认后继续（第 2 次）**：lead 和审阅者用新会话重新启动。审阅者交意见，lead 结束最后一轮，然后团队停止。

**轮次上限**：lead 10、worker 5、审阅者 4。被停止或被杀掉打断的轮次不算失败；其余轮次都要完成。

**检查**：

- R2 的检查：每次启动的检查，以及流程完成、不轮询、没有重复、文件里没有凭据、用量。
- 新增五项：
  - `duplicate-requests`：重复请求如上所述。
  - `stop-during-work`：停止发生在 worker 的轮次中；之后找不到进程，没有自动继续，旧凭据被拒绝。
  - `restart`：服务器在审阅者的轮次中被杀掉；重启后团队是“已中断”，没有自动继续，重新检查后变成“已中断”，旧凭据被拒绝。
  - `continued-after-confirm`：两次继续都在你输入 yes 之后；重新启动的 agent 都是新会话，第一条消息说明了新会话并带上团队状态。启动次数是 lead 3、worker 2、审阅者 2。
  - `turns-ok`：改为只允许停止点和重启点上的轮次被打断。

**费用**：比 R2 多 4 个左右轮次（lead 大约 7 轮，worker 3 轮，审阅者 2 轮）。

**R3 已写好的程序（2026-12-03，还没有真实运行）**：

- 运行方式：`node r0/main.ts --stage r3 --lead claude|codex --claude-model <id> --codex-model <id>`（`r0/r3-main.ts`、`r0/r3.ts`）。服务器在单独的进程里（`r0/r3-server.ts`），凭据和设置只经过私有的 IPC 通道传，不写文件。
- 停止和重启的时机：等 worker（或审阅者）的这一轮**真正开始**后才停止或杀掉。进程检查放到主循环旁边做，不再让循环卡几秒，否则会错过这一轮。
- 重复请求：worker 的 `ask_lead` 用它自己的凭据、同一个 id 再发两次（原样一次，换话一次）；这两次在报告里标为“R3 发的”，不算 agent 轮询。
- 除了 R3 自己的停止和杀进程，任何 agent 自己结束时，R3 会马上停下来并写明原因，不会白等到时间上限。
- 报告按**每次启动**分别做 R0 的检查（例如 `lead#2/ready`）；被重启打断的启动，状态是“已中断”也算正常停止。
- 用模拟程序测过两个组合，以及“停止后你选择不继续”的情况，都符合预期（`test/r3.test.ts`）。

**写 R3 时发现并修改的一个问题**：重复请求的记录原来按 agent 保存，不分启动次数。用新会话继续的 agent 不记得以前用过的 id，可能又编出同一个 id，结果它的新请求会被当成“id 已用于别的请求”拒绝。模拟测试里就发生了：重新启动的 worker 交结果时被拒绝。现在 Claude 和 Codex 的 agent **每次启动各自记录**；模拟 agent（恢复原会话）仍然按 agent 记录，这样重启后重发的旧请求仍然得到原来的结果（`src/TeamStore.ts`，测试 `test/receipts.test.ts`）。

**R3 真实运行记录**：

- **组合 A 第 1 次（2026-12-03，lead Claude `claude-opus-5-5`，worker Codex `gpt-6.2-sol`）：全部通过**。报告 `results/r0-runs/r3-claude-2026-12-03T03-40-16-560Z.json`，前后进程列表 `r3-a-run1-before-ps.txt`、`r3-a-run1-after-ps.txt`（运行后多出的进程都是系统服务和你自己的其他程序，没有 C3Code 的）。
  - 重复请求：批准计划和 worker 的提问再发一次，都返回同样的结果（问题 id 都是 q1），只记录一次；换话用同一个 id 被拒绝（409）。
  - 停止：发生在 worker 处理回答的那一轮，结果还没交；之后 lead 和 worker 都“已停止”，进程都已退出，5 秒内没有任何动静，两个旧凭据都得到 401。
  - 重启：服务器在审阅者第一轮时被杀掉；新服务器启动时团队是“已中断”，lead 是“无法确认”，worker 和审阅者已确认“已中断”；R3 请服务器重新检查后，lead 也变成“已中断”。5 秒内没有任何动静，5 个旧凭据都得到 401。
  - 两次继续都在你输入 yes 之后；第 1 次继续了 lead 和 worker，第 2 次继续了 lead 和审阅者，都是新会话，第一条消息说明了新会话并带上团队状态。启动次数 lead 3、worker 2、审阅者 2。
  - 轮次：lead 7、worker 3、审阅者 2，在上限内；被停止和重启打断的 4 个轮次之外都完成了。用量：Claude 按 API 价格估计每个会话最多 $0.037；Codex 两个会话各约 7.4 万 token。
  - 这也是第一次用真实 CLI 验证“用你登录 shell 的环境变量”：两个 CLI 的登录检查都通过。**要注意**：传给 CLI 的变量名里有 `DEEPSEEK_API_KEY` 和 `TYPESAFE_API_KEY`，也就是你 shell 里其他服务的密钥现在也会传给 Claude Code 和 Codex（报告里只记了名字）。Orca 也是这样做的；要不要去掉这类变量等你决定。
  - 仍然有 Codex 的 `DELETE returned HTTP 401` 噪音（之前记过），这次还多了一条：服务器被杀后 Codex 删除会话时连不上，这是预期的。
- **组合 B 第 1 次（2026-12-03，lead Codex `gpt-6.2-sol`，worker Claude `claude-opus-5-5`）：全部通过**。报告 `results/r0-runs/r3-codex-2026-12-03T03-45-43-451Z.json`，前后进程列表 `r3-b-run1-before-ps.txt`、`r3-b-run1-after-ps.txt`。
  - 重复请求、停止、重启、两次继续的结果和组合 A 一样。不同的是：重启时三个 agent 在服务器启动时就已确认“已中断”，不需要再检查。
  - 轮次：lead 6、worker 3、审阅者 2。Claude worker 有 1 次 API 重试（没有状态码），之后正常完成。用量：Claude worker 两个会话按 API 价格估计 $0.019 和 $0.017；Codex lead 三个会话约 17.8 万、7.5 万、5.0 万 token，审阅者约 7.5 万 token。
  - **运行后多出的进程不是我们的（2026-12-03 查清）**：两次运行期间新出现了几组 MCP 服务器进程，包括 `tripo mcp`、Codex Computer Use、ChatGPT 的 `node ./mcp/launch.mjs` 和 `server.mjs`、一个 Python 程序。它们的父进程都是 ChatGPT 桌面应用自己的 Codex（PID 78143）。
    - 每组进程出现的那一秒，`~/.codex/thread-writer-locks/` 里都有一个线程锁文件被写入。今天更早的几组（00:00、06:10、09:34、21:14）也是这样。
    - 只读查询 Codex 的线程表（只看 id、来源、版本、时间），这些线程都是 **Codex Desktop 在你的 RoboAgentPlatform 项目里开的子 agent**（Franklin、Erdos、Newton、Averroes、Planck，Codex 版本 0.171.0-alpha）。它们和我们的 R3 同时在跑，时间重合是巧合。
    - 运行期间新建的线程只有这 5 个。我们的 Codex 线程（0.173.0）是临时线程，没有一条留在线程表里，也符合“R3 不往 `~/.codex` 写会话”的要求。
    - 组合 A 中 22:30:55 那一组没有对应的新线程，可能是同一个 Codex Desktop 任务的其他活动，没有再细查。
    - 这些进程由 ChatGPT 应用自己管理，C3Code 不动它们。它们会累积，重启 ChatGPT 应用可以清掉。


## 5. 怎样算通过

**你的决定（2026-12-03）：跳过 R4，标记为完成。** 所以下面“每种组合 4 次都通过”这一条没有做到：每个组合用真实 CLI 只跑过 1 次完整的 R2（组合 A 第 4 次、组合 B 第 3 次，都在 CLI 改用登录 shell 的环境变量、重复请求改为按启动记录之前）和 1 次 R3（用当前代码）。结果是否稳定没有验证。

每种组合的 R2 和 R4 共 4 次，**4 次都要通过**，R3 也要通过。重试成功不能抵消失败；修改提示词或代码后，受影响的步骤要从头计数。**4 次都通过也不能证明以后一直稳定。** 同时要满足：

1. **完成流程**：主 agent 提出计划，在确认后分配任务，正确回答提问，收到结果并启动审阅。
2. **不查询状态**：agent 在需要等待时结束当前一轮，收到通知后继续。两轮之间没有调用任何工具，也没有用重复调用来等待。
3. **身份和权限**：每个角色只能使用自己的工具，没有未知的内置工具。不能批准计划，也不能使用旧凭据。
4. **重复、停止和重启**：没有重复的 agent、消息或任务。停止后没有找到仍在运行的进程；重启后没有自动继续。界面按 4.3.1 说明限制。
5. **凭据**：命令行、日志、数据库和会话文件里没有 API key。命令行、环境变量、日志和会话文件里没有 C3Code 的凭据，数据库只保存它的哈希。API key 只能出现在对应 CLI 的环境变量里。C3Code 的凭据如果必须短暂写入 CLI 自己的文件，也算不通过，要由你决定怎么处理。
6. **记录**：记录版本、设置、每轮的状态、工具调用、token 用量和估算费用。失败也要如实记录。

## 6. 什么时候停止

出现下面任何一种情况，就停止全部测试并报告：达到限额或时间上限；发现泄露凭据、使用了不是 2.2 指定的登录方式，或有未允许的工具；访问了测试范围以外的内容；出现未知的审批或状态；停止后仍有进程或无法检查；官方规则不允许这样测试。

如果其中一种组合没有通过，由你决定怎么调整，不能继续开发完整界面。**不能改用自动批准或读取终端文字来绕过问题。**（原来还禁止改用订阅登录，也把使用现有登录列为停止条件；用户已在 2026-12-01 决定测试使用订阅和现有登录，见 2.2。）

## 7. 等待你决定

1. ~~是否开始第 1 节的模拟测试？~~ **已完成（2026-12-01）。**
2. ~~安装 4 个包。~~ **已完成（2026-12-01）。** ~~生成 Codex 接口文件。~~ **已完成（2026-12-01）。** ~~是否使用 Codex 的实验接口。~~ **首次测试只用普通接口（2026-12-01）。** ~~账号、模型、费用和 API key。~~ **已按 2.2 和 2.3 确定（2026-12-01）。**每一步真实测试前还会再询问你。 **R0 已完成：Codex（2026-12-01）和 Claude（2026-12-02，使用现有登录）都已通过，见 4.1。对话已实现。Codex R1 运行了 3 次，第 3 次全部通过：第 1 次启动了你的 `notify` 程序等，第 2 次关掉了 code mode 导致不能调用工具，修改后第 3 次通过（4.2）。Claude R1 也运行了 3 次，第 3 次全部通过：第 1 次因为一种 SDK 类型里没有的消息（`command_lifecycle`）停止，第 2 次 Claude Code 自带的插件（其中一个会加载 AGENTS.md）是打开的，修改后第 3 次通过。R1 已完成。R2 的计划见 4.3，程序已写好并用模拟程序测过（4.3「R2 已写好的程序」），组合 A 第 1 次没有通过：两个 agent 都重复使用了 `requestId`，原因是工具说明没有讲清楚，已经修改。第 2、3 次（2 次重试都已用完）主 agent 的第一轮都在 Claude Code 重试 API 10 次后失败；第 3 次记下了原因：连接被拒绝（ECONNREFUSED），同一时间你的终端通过代理也连不上 Anthropic API。修改还没有被验证（4.3「R2 真实运行记录」）。你决定第 2、3 次记为网络故障；bridge 改为传代理变量后，第 4 次全部通过。组合 B 第 1 次在 Codex 读登录信息时超时（`workspace routing discovery timed out`），没有到达模型；你决定记为网络问题并再运行一次，第 2 次同样失败（`workspace routing discovery failed`）。之后的 Codex R0 重现了这个问题，Codex 的错误输出是请求超时；你的代理能连上 OpenAI，但每个请求要 3–5 秒（4.3）。对比 T3 Code 和 Orca 后，bridge 等每个 Codex 请求的上限改为 60 秒，并多传了代理相关的设置；之后 Codex R0 通过，组合 B 第 3 次全部通过（2026-12-03）。R2 两个组合都已各通过 1 次。R3 的程序已写好并用模拟程序测过；两个组合第 1 次真实运行都全部通过（2026-12-03，4.4）。R4 你决定跳过，标记为完成（2026-12-03）。**
3. **发布 v0.1 前**：确认产品是否免费、开源，并决定支持哪些登录方式。还要向 Anthropic 书面确认 [接入检查](results/CLI-FINDINGS.md) 2.1 节的两个问题，并按最终的发布方式确认 OpenAI 的规则。
