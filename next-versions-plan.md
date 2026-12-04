# M1 之后的版本规划

> 日期：2026-12-03。状态：**已采用（2026-12-03）**。第 4 节的第 1、3、5 项已决定，以 [v0.1-plan.md](v0.1-plan.md) 第 12 节为准。第 3 节还没有并入 [release-plan.md](release-plan.md)，在那之前 v0.2 以后的内容仍以 [release-plan.md](release-plan.md) 和 [ui-design.md](ui-design.md) 为准。
> 依据：[M1 报告](work/m1-collab/results/M1-SIM-REPORT.md) 第 10 节、[真实测试计划](work/m1-collab/REAL-TEST-PLAN.md)、[接入检查](work/m1-collab/results/CLI-FINDINGS.md)。

---

## 1. 现在的位置

- **M0 已完成**（2026-12-01）。
- **M1 的协作接口验证已完成**（2026-12-03）：真实的 Claude Code 和 Codex 在两种组合下都通过了 R0–R3。R4 跳过，稳定性没有验证。
- **v0.1 的产品代码还没有开始。** `work/m1-collab/project` 是测试用的原型（`src/` 约 3000 行），M1 报告说明它不能直接用于 v0.1。可以沿用的是规则、适配器和 bridge 的做法，以及测试。

**M1 验证的范围比 v0.1 小得多。** 为了只测协作接口，M1 做了这些限制：

| M1 的做法 | v0.1 需要的 |
| --- | --- |
| 关掉 agent 自带的全部工具：Claude 内置工具为空，Codex 只读、没有命令工具 | 执行 agent 要在 worktree 里改文件、运行命令 |
| 所有审批一律拒绝 | 审批转给用户，用户可以批准一次或拒绝并说明 |
| 工作目录是空的临时文件夹 | 用户的真实仓库，每个执行 agent 一个 worktree |
| 只有 1 个 worker | 最多 3 个 agent 同时工作 |
| 没有合并、范围检查、冲突、返工 | 这些都是 v0.1 的核心流程 |
| 只用订阅登录，只在 macOS 上 | 登录方式和支持的系统都还没有决定 |

所以 **v0.1 最大的技术风险从「agent 能不能协作」变成了「agent 改文件和运行命令时，C3Code 能不能管住」**。

---

## 2. v0.1 剩下的工作：M2–M8

**2026-12-03 更新**：按你的决定，v0.1 剩下的工作编号为 M2–M8，接在 M1 后面；原来的 M2、M3、M4 顺延为 M9、M10、M11。另外 v0.1 加入 DeepSeek Harness 和 Antigravity，多了一步 M4。每一步的详细内容、通过条件和需要的决定见 **[v0.1-plan.md](v0.1-plan.md)**。

| 里程碑 | 内容 |
| --- | --- |
| M2 开工准备 | 开工前的决定；M3、M4 的测试计划；查清审批接口和 dsh、Antigravity 的接入方式 |
| M3 工具和审批验证 | Claude 和 Codex 开放写文件和命令，审批转给用户，2 个 worker 同时工作 |
| M4 ACP 接入验证 | dsh 和 Antigravity 通过 ACP 接入，做到 M1 和 M3 的程度 |
| M5 server 核心 | 正式的 server、三个适配器、本机安全 |
| M6 Git 层 | worktree、范围检查、合并、冲突、保存分支 |
| M7 Web 界面 | 完整界面 |
| M8 发布前 | 真实 agent 跑完整流程，登录方式和文档 |

## 3. v0.2 以后的版本

版本顺序（[release-plan.md](release-plan.md) 第 2 节）不变，编号改为 M9–M11；DeepSeek Harness 从 v0.5 提前到 v0.1。M1 的发现对后面几个版本的影响：

| 版本 | 要补充的内容 |
| --- | --- |
| **v0.2 Git 工作流和基础证据** | 证据里记录 agent 运行时的 CLI 版本、登录方式和传入的环境变量名（M1 的报告已经这样记）。如果决定支持 Linux，从这个版本开始实现 Linux 的进程检查，并让 CI 运行 |
| **v0.3 远程访问** | 没有影响。手机上处理审批时，也要显示完整命令、工作目录和原因 |
| **v0.4 可信合并** | 没有影响。verifier 用新会话时沿用「新会话加团队状态」的做法 |
| **v0.5 ACP agent**（M11-2） | 通用 ACP 适配器在 v0.1 的 M4 已经写好（dsh、Antigravity），v0.5 加 Grok Build、Cursor 和 OpenCode。M1 的几条设计要做成通用规则，不只给 Claude 和 Codex：每个 provider 声明能否恢复会话，按这个决定重复请求的记录方式和继续的做法；使用登录 shell 的环境并去掉不该传的变量；代理和 loopback；启动阶段每个请求有足够长的上限；未知消息停止团队 |
| **v0.6 预算** | **订阅登录时没有真实费用**：M1 里 Claude 的费用是按 API 价格估算的，Codex 只报告会话累计 token。预算要分开显示「估算」和「实际」，看不到用量的 agent 不能声称能限制费用（发布条件里已有） |
| **v0.7 终端 agent** | 没有影响 |
| **v1.0** | 2.3 的「公布正式支持的 agent 版本」要包括：每个 CLI 版本都用录制的回放测试过。M1 里 Claude Code 2.1.333 有好几种 SDK 类型里没有的消息，升级 CLI 时很可能再出现 |

**每个版本都要做的**：升级 Claude Code、Agent SDK 或 Codex 前，先跑录制的回放测试，再跑真实测试（[release-plan.md](release-plan.md) 4.5 已有）。建议补一条：**新版本 CLI 出现未知消息时，C3Code 停止团队并提示用户，不猜测含义**。

---

## 4. 需要你决定的事

按需要的时间排序。

> **v0.1 的决定以 [v0.1-plan.md](v0.1-plan.md) 的编号为准**，和这里不同：本表第 1 项是那边的决定 1，第 3 项是决定 2，第 5 项是决定 6，第 6 项是决定 7。第 2 项在 M3 的报告里回答，第 4 项在 M8 完成。

| # | 决定 | 什么时候需要 | 建议 |
| --- | --- | --- | --- |
| 1 | **shell 环境里的其他密钥要不要传给 CLI**。M1 里 `DEEPSEEK_API_KEY` 等会传给 Claude Code 和 Codex；M3 起 agent 能运行命令，就读得到它们 | M2 | **已定（2026-12-03）**：和 Orca、T3 Code 一样全部传入，按 agent 可以加变量或设为空。没有采用这里原来的建议（按名字去掉，DeepSeek superagent 的做法） |
| 2 | **Codex 不能限制读文件**，接受并在界面说明，还是要求别的隔离 | M3 结束时 | 先看 M3 的结果。[ui-design.md](ui-design.md) 4.4 已经说明 worktree 不是沙箱，倾向于如实说明 |
| 3 | **M3 和 M8 跑几次真实测试**，用来补 R4 没做的稳定性检查 | M2 | **已定（2026-12-03）**：M3 每个组合 1 次，M8 每个组合 2 次；每次运行仍然单独批准 |
| 4 | **v0.1 支持哪些登录方式，产品是否免费、开源** | M8 之前（不影响开发） | 尽早向 Anthropic 书面确认 [接入检查](work/m1-collab/results/CLI-FINDINGS.md) 2.1 的两个问题，这需要你来发。开发时 API key 和现有登录都支持 |
| 5 | **v0.1 是否支持 Linux** | M5 之前 | **已定（2026-12-03）**：v0.1 不支持，放到 v0.2 或以后；进程检查要单独实现和测试 |
| 6 | **v0.1 最低支持的 Node 版本** | v0.1 发布前（和 [release-plan.md](release-plan.md) 4.2.1 一致） | 在那之前沿用 M0 的做法：用 Node 26 开发，CI 同时测 Node 24，不承诺支持 Node 24 |
| 7 | 产品的新名字和标语 | v1.0 之前 | 不影响开发 |

---

## 5. 下一步

1. ~~你看这份草案，决定第 4 节的第 1、3 项。~~ 已完成（2026-12-03）。
2. 写 M3 和 M4 的测试计划（像 [真实测试计划](work/m1-collab/REAL-TEST-PLAN.md) 一样，先定通过标准再写代码）。
3. 采用后，把第 3 节合并进 [release-plan.md](release-plan.md)。M2–M8 的编号已经写进 [release-plan.md](release-plan.md) 和 [c3code-approach.md](c3code-approach.md) 的里程碑。
