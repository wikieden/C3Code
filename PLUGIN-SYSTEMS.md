# 插件系统：T3 Code、Orca、dsh、Claude Code、Codex 各怎么做，C3Code 怎么做

> 日期：2026-12-08。状态：**第 4 节的决定已定（2026-12-08，见第 6 节）**；没有改代码。
> 依据：
> - Orca 源码（519f4982）：`skill-guides/orca-plugin-authoring/`（含 `references/manifest.md`、`cli.md`）、`src/main/plugins/`、`docs/site/content/docs/cli/skills.mdx`；
> - T3 Code 源码（c2c02575）：`CONTRIBUTING.md`、`docs/user/{tools,workflows,outside-agents,managed-policy,t3-json}.md`；
> - dsh 本地克隆（841f76d3）：`docs/architecture.md`、`SAFETY.md`、`packages/boot/plugin-manager`、`packages/extensions/cordis-host-runner` 的 README；
> - Claude Code 2.1.337 和 Codex 0.174.0：只看了 `claude plugin --help` 和 `codex plugin --help`。
> 起因：决定 K（插件系统）你说「看下几家都是怎么做的」。

## 0. 结论

1. 五家走了三条路：
   - **不做插件，靠协议扩展**：T3 Code。
   - **分级授权的插件**：Orca。
   - **一切皆插件**：dsh。
   - Claude Code 和 Codex 是 agent 自己的插件市场，C3Code 可以**借用**它们，不用自己建。
2. **Orca 的设计最值得学**。插件先声明自己要多大权限（4 级），用户按指纹批准；权限变了要重新批准；目录钉死在某个 commit 并校验哈希；可以远程吊销。
3. **但 Orca 也有一个关键弱点**：能跑代码的插件（trusted-worker）在独立的 Node 进程里运行，**声明的权限只限制它能调用哪些 Orca 接口，不限制它读写文件、上网、起进程**。它自己的文档也写着「unsandboxed：只用于你信任的代码」。dsh 的情况更糟：插件和主进程在同一个进程里。
4. **对 C3Code 的建议**：
   - v0.1 不做插件系统，用三种已有的方式扩展：项目配置、skill、agent 的插件市场。
   - v0.1 之后如果要做，照 Orca 的分级和批准流程做，并补上它缺的一块：能跑代码的插件在系统层面受限。

## 1. 五家对比

| | T3 Code | Orca | dsh | Claude Code | Codex |
| --- | --- | --- | --- | --- | --- |
| **有没有插件系统** | **没有**，贡献规则明确拒绝「扩展、插件、新连接方式」 | 有，`orca-plugin.json` | 有，而且**一切都是插件**（Cordis），连 agent 循环、模型适配、会话日志都是 | 有，`claude plugin` + 市场 | 有，`codex plugin` + 市场 |
| **扩展能做什么** | MCP server（所有 agent 共用）、skill、**Workflows**（TS 脚本，串 agent、代码步骤、定时、webhook、人工批准，能跨重启，Labs）、`t3.json` 项目动作、管理员策略；T3 自己当 MCP server 给外部 agent 用 | 主题、终端配色、图标、语法高亮、语言包、自定义编辑器、侧栏面板、命令和快捷键、状态栏、设置、**事件订阅**和 **hook**（`agent.launch.before`、`agent.prompt.before`、`agent.tool.before/after`、`terminal.send`、`workspace.create.*`、`editor.save.before`）、VM 配方 | 任何东西：替换模型、工具、沙箱、存储、界面、循环本身；YAML patch 按 id 替换任意一行 | skill、命令、子 agent、hook、MCP server（`plugin details` 会显示 token 成本；有 `plugin eval`） | 从市场安装插件（只看了命令帮助） |
| **权限模型** | 不适用；管理员策略可以锁权限模式、允许的 provider | **4 级 execution**：`data` → `declarative` → `sandboxed-ui` → `trusted-worker`；15 种 capability（`workspace:read/write`、`agent:launch`、`terminal:send/read`、`secrets:own` …），最多 32 个 | 没有分级；`SAFETY.md`：插件可能损坏主机或泄露凭据，用前自己审 | 未核对 | 未核对 |
| **代码在哪里跑** | 不适用 | 面板：沙箱里的 UI；worker：**独立 Node 子进程**，capability 只管 Orca 接口，**不限制文件、网络、进程**；hook 出错时可设 `pass` 或 `deny` | **主进程里**；agent 生成的动态插件跑在 `node:vm` 里，文档明说「不是安全边界」 | agent 进程里 | agent 进程里 |
| **怎样批准** | 不适用 | 纯内容的插件（主题等）不用批准；其余列出要的权限，用户按**指纹**批准；新权限或命令改了要**重新批准** | 由用户自己审；插件管理器只管开关和安装 | 安装时选择 | 安装时选择 |
| **来源和更新** | 不适用 | 官方和社区目录（GitHub 仓库 + `orca-plugin` topic）；**钉死 commit、校验 SHA-256**；自动更新，权限变了先停下等批准；**远程吊销名单**（kill list）；团队策略可以要求或禁止某些插件 | npm 或 Git（Git 要钉 40 位 commit）；官方目录 + 大量非官方目录（2,000 到 3 万多，数字对不上） | 市场（`plugin@marketplace`） | 市场 |
| **怎样把 skill 给 agent** | 用户把 skill 复制进 agent 的 skill 目录 | `npx skills add`，装的是**短的「存根」**：只告诉 agent 什么时候用、怎样从正在运行的 Orca 取与版本匹配的完整说明，Orca 升级时说明跟着变 | dsh 自己的 skill 包 | 插件里带 skill | 插件里带 skill |

## 2. 各家的取舍

**T3 Code：靠协议，不靠插件。**
- 好处：支持面小，代码质量和体验好控制；MCP、skill 是各家 agent 都认的标准。
- 代价：社区加不了界面和功能，只能开 issue 等团队（provider 请求的点赞数是它 issue 里最高的）。

**Orca：分级授权。**
- 好处：主题、语言包这类纯内容零风险、零打扰；要权限的插件把权限摆在用户面前；吊销、团队策略、钉死 commit 都齐。
- 代价：
  - worker 实际上不受限，批准的「权限」给人的安全感比真实的大；
  - 插件、目录、更新、吊销是一整套系统，Orca 的 `src/main/plugins/` 有十几个子目录；
  - 插件多了也会带来性能问题（Orca 最大的问题就是性能）。

**dsh：一切皆插件。**
- 好处：什么都能换，适合研究。
- 代价：
  - 插件不隔离，社区目录又多又杂，安全全靠用户自己；
  - 配置复杂（Cordis、Profile、Bundle、patch），评测里被批评最多的就是这点；
  - 还允许 agent 自己生成插件，在不是安全边界的 `node:vm` 里跑。

**Claude Code 和 Codex：agent 自己的市场。**
- 对 C3Code 来说，这是**现成的分发渠道**：`c3code` 的 skill 和 hook 可以做成它们的插件，用户用自己熟悉的方式安装和卸载。

## 3. C3Code 怎么做

### 3.1 v0.1：不做插件系统，用三种已有的方式扩展

| 想扩展的 | 用什么 | 对应 |
| --- | --- | --- |
| 自己加一个 agent（Orca 用户点赞多的「自定义 agent 预设」#2284） | `c3code.yaml` 里写启动命令、状态来源（hook / 终端输出）、能不能挡守护命令 | COMBINED-DESIGN 机制 1 |
| 让 agent 会用 C3Code | `c3code` skill，学 Orca 做成**存根**：skill 只说什么时候用，完整说明由 `c3code skill get` 从正在运行的版本取，升级不会过期 | O5 |
| 给所有 agent 加工具 | MCP server 由 C3Code 统一配给 agent（学 T3 的 Tools），secret 走 C3Code 的存储，不写进设置文件 | O3 |
| 各行业的环境 | 配方（配置 + skill） | COMBINED-DESIGN 第 3 节 |

skill 怎样装进 Claude 和 Codex，在 O5 时定。有两个办法：
- 照 Orca，装进 agent 的全局 skill 目录（和决定 A 的全局 hook 同一类改动，第一次装前问你）；
- 做成 Claude Code、Codex 的插件，走它们自己的市场。

### 3.2 v0.1 之后（如果要做）：照 Orca 的分级，补上它缺的隔离

| 照 Orca 做 | 改进 |
| --- | --- |
| 4 级 execution 和 capability 清单；纯内容的插件不用批准 | — |
| 按指纹批准，权限或命令变了重新批准 | 批准和吊销都是事件存储里的事实，能查、能回放 |
| 目录钉死 commit、校验哈希；远程吊销名单 | — |
| hook：`agent.tool.before` 等，出错时 `pass` / `deny` | 守护命令（决定 G）也用这套：一条守护规则就是一个内置的 `deny` hook |
| worker 在独立进程里跑 | **worker 真的受限**：Node 的权限模型（`--permission`）或系统沙箱只放开它声明的文件和网络；做不到的平台照实显示「不受限」，和守护命令的「挡不住」一样 |
| 插件也有资源上限 | 每个 worker 的内存、CPU 有上限，长跑测试里包括插件（避免 Orca 的性能问题） |

**不学的：**
- dsh 的同进程插件；
- 「一切皆插件」；
- 让 agent 自己生成并加载插件。

## 4. 要你定的事

| 决定 | 选项 | 建议 |
| --- | --- | --- |
| **K. 插件系统**（改写原来的 K） | ① v0.1 不做（用 3.1 的三种方式），之后按 3.2 做；② 现在就照 Orca 做；③ 永远不做，照 T3 | **①**。v0.1 在等 Orca 路线；3.1 已经覆盖用户最想要的（自己加 agent）。3.2 的设计先写在这里，做的时候不用从头想 |
| **J**（上次没定） | 见 [DSH-COMBINATION.md](DSH-COMBINATION.md) 第 6 节；上次讨论的折中：只把「结果未知」和「执行前落盘的测试」放进 v0.1，信箱回放和交付物对照放到之后 | 完整版或折中版由你定；我倾向**折中版**，因为 v0.1 已经在等 |

## 5. 局限

- Claude Code、Codex 的插件系统只看了命令帮助，没读文档，权限和隔离方式未核对。
- Orca 的插件代码只读了说明文档和目录结构；「worker 不受限」来自它自己的文档（`cli.md`、`workflow.md` 里的 unsandboxed 说明），没有实测。
- Node 权限模型能限制到什么程度（文件、子进程、网络）要按 C3Code 固定的 Node 版本（26 和 24）实测，并且它不是完整的沙箱。

## 6. 你的决定（2026-12-08）

你选「Approve as recommended」：

- **K**：选 ①。v0.1 不做插件系统，用 3.1 的三种方式扩展：
  - `c3code.yaml` 里自己加 agent；
  - `c3code` skill 做成存根；
  - MCP server 由 C3Code 统一配给 agent。

  v0.1 之后如果要做，按 3.2 做：照 Orca 的分级和批准流程，能跑代码的插件在系统层面受限。
- **J**：选折中版。
  - 放进 v0.1：
    - 「结果未知」：重启后，没完成的副作用不重试，出卡片让你决定；它不能算通过的证据。
    - 「执行前落盘」的测试：数据库写不进去就不执行。
  - 放到 v0.1 之后：信箱回放、交付物对照、jobs、goal、guard。
  - 写进 [ARCHITECTURE-PLAN.md](ARCHITECTURE-PLAN.md) 第 12 节（R2、R3）。
