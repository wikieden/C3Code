# T3 Code 和 Orca：GitHub issue、PR 和社区评价

> 日期：2026-12-08。依据：两个仓库的 GitHub 数据（issue 按点赞数和评论数排序、最近合并的 300 个 PR、贡献规则）、Hacker News 讨论、网上的评测文章。
> 和 [ARCHITECTURE-DEEPDIVE.md](ARCHITECTURE-DEEPDIVE.md)（看源码）互补：这份看**用户遇到什么问题、社区怎么说**。
> 数字都是 2026-12-08 查的；评测文章不少是 SEO 内容，只用来看大家的共识，具体事实以 GitHub 为准。

## 0. 结论

| | T3 Code | Orca |
| --- | --- | --- |
| **一句话** | 小团队把关、结构化的「agent 控制台」：线程、检查点、diff、远程/手机 | 终端优先的「agent IDE」：每个 agent 是真实终端里的官方 CLI，worktree 并排，什么 agent 都能接 |
| **最大的长处** | 结构化数据（每轮检查点和 diff、线程跨设备）；代码质量把关严 | 接 agent 的范围广（几十种 CLI）；发版快；功能多（SSH、任务来源、手机、Design Mode） |
| **最大的问题** | **信任**：遥测默认开启、读过 Claude/Codex 的登录文件；**每接一个 provider 就多一类 bug** | **性能和资源**：内存泄漏、卡顿、进程太多；**问题积压**（7,096 个未关闭 issue） |
| **社区情绪** | 关注度高但两极：喜欢它的界面和远程，反感遥测事件和「不要来贡献」 | 普遍好评（「第一个在 Linux 上真正好用的」），抱怨集中在慢和占内存 |
| **对 C3Code 最重要的教训** | 不读 agent 的登录文件、遥测必须事先同意；数据迁移不能丢检查点 | 信箱提示只投「需要处理」的消息；ptyd 要限内存、测长时间运行；输入法要测 |

## 1. 规模和节奏

| | T3 Code（pingdotgg/t3code） | Orca（stablyai/orca） |
| --- | --- | --- |
| 建立 | 2026-02-08 | 2026-03-17（YC 投资的 Stably AI） |
| star / fork | 93,182 / 15,938 | 165,757 / 10,645 |
| 版本 | v0.1.15 + nightly | v1.4.299，每天几个版本 |
| issue | 未关闭 1,678，已关闭 10,707（未关闭 bug 269） | 未关闭 **7,096**，已关闭 10,409（未关闭 bug 1,126） |
| PR | 未关闭 2,915，合并 17,071，**关掉没合并 13,379** | 未关闭 4,957，合并 28,749，关掉没合并 9,117 |
| 最近 300 个合并 PR 用了多久 | 约 37 小时 | 约 19 小时 |
| 其中来自 fork（外部）的 | 183（61%） | 91（30%） |
| 谁合并的 | **juliusmarminge 一个人合并了 268 个（89%）** | nwparker 149 个，其余由作者（核心团队）自己合并 |
| PR 大小（改动行数，中位数 / 90%） | 41 / 221 | 177 / 1,177 |
| PR 类型 | fix 88%、perf 6%、feat 3% | fix 65%、perf 13%、feat 8% |

**读法：**
- T3 Code 是「很多外部小修补 + 一个人把关」：PR 小、几乎全是 fix，合并几乎都经过同一个人。关掉没合并的 PR 和合并的差不多多，是规则使然（见 2.1）。
- Orca 是「核心团队快速推进」：PR 更大、perf 比例高（他们在专门做性能），外部 PR 少，团队成员自己合并。
- 两边一天都合并一两百个 PR，大部分是修 bug，说明两个产品都还在**快速变化、问题很多**的阶段。

## 2. T3 Code

### 2.1 贡献规则（社区争议的来源之一）

[CONTRIBUTING.md](https://github.com/pingdotgg/t3code/blob/main/CONTRIBUTING.md) 写得很直接：外部只接受**修 bug** 的 PR；新功能、UI 大改、新 provider、架构改动、新认证方式、新平台**一律自动关闭**；「想找第一个项目练手？别来」。被列在 `.github/VOUCHED.td` 的「担保贡献者」可以同时开最多 3 个小功能 PR。标签里有 `vouch:trusted` / `vouch:unvouched`、`needs-julius`、`takeover`（团队接手外部 PR）。

- **好处**：代码质量稳、架构不会被外部 PR 带偏（这和它严格的 Effect 分层、36 条 oxlint 规则一致）。
- **代价**：审阅全压在一个人身上（89% 的合并）；外部想加 provider 只能开 issue 等；关掉的 PR 多，劝退一部分人。

### 2.2 确定的问题（按 issue 热度）

| 类别 | 例子 | 说明 |
| --- | --- | --- |
| **隐私和信任** | [#4123](https://github.com/pingdotgg/t3code/issues/4123) 官网曾写「No telemetry unless you opt in」，后来删掉，遥测默认开启；2026-11 v0.1.11 被发现在第一次启动时读 `~/.codex/auth.json`、`~/.claude.json`，把账号 ID 做无盐哈希后上报（[HN](https://news.ycombinator.com/item?id=50636552)） | 11-24 已改为不读登录文件、换成随机安装 ID。但事件在 X 和 HN 上发酵，有人 fork 去掉遥测。**这是它目前最伤口碑的事** |
| **每个 provider 都是一类 bug** | Antigravity：token 存储 [#41973](https://github.com/pingdotgg/t3code/issues/41973)（87 条评论，未关闭）、用量显示 [#43955](https://github.com/pingdotgg/t3code/issues/43955) [#50247](https://github.com/pingdotgg/t3code/issues/50247)、后台命令提前结束 [#36105](https://github.com/pingdotgg/t3code/issues/36105)；Cursor/OpenCode 找不到 skill [#2736](https://github.com/pingdotgg/t3code/issues/2736)；OpenCode Auto 模式不管权限 [#11458](https://github.com/pingdotgg/t3code/issues/11458)；Codex Auto 模式关掉网络 [#13987](https://github.com/pingdotgg/t3code/issues/13987) | 未关闭 issue 标题里 Antigravity 133 个、Claude 139、Codex 97。**结构化接入（解析每个 CLI 的协议）要跟着每个 CLI 的版本走**，CLI 一升级就坏 |
| **用量和速度** | 用量是原生 Claude 的 3–5 倍 [#7338](https://github.com/pingdotgg/t3code/issues/7338)（81 条评论）；同一任务比 Codex 慢 4 倍 [#695](https://github.com/pingdotgg/t3code/issues/695)；上下文丢失 [#2140](https://github.com/pingdotgg/t3code/issues/2140) [#2256](https://github.com/pingdotgg/t3code/issues/2256) | 包一层后，用户直接拿它和官方 CLI 比 token 和时间 |
| **架构迁移的代价** | Orchestrator V1→V2 [#14871](https://github.com/pingdotgg/t3code/issues/14871)：线程文字保留，但**旧的检查点、diff、工具记录、审批记录、计划都不迁移** | 事件存储换结构时选择了丢历史 |
| **远程连接** | T3 Connect 504 [#16810](https://github.com/pingdotgg/t3code/issues/16810)、Windows 上开通失败 [#14070](https://github.com/pingdotgg/t3code/issues/14070)、局域网只能 http [#26840](https://github.com/pingdotgg/t3code/issues/26840)、手机配对后 websocket 断 [#5093](https://github.com/pingdotgg/t3code/issues/5093) | 远程和多环境是卖点，也是 bug 集中的地方 |
| **大仓库** | 检查点在大工作区里超过 git 30 秒超时、永远完不成 [#26227](https://github.com/pingdotgg/t3code/issues/26227) | 每轮 git 快照在大仓库上贵 |
| **界面细节** | 正在运行时往上翻会被拉回底部 [#4668](https://github.com/pingdotgg/t3code/issues/4668)；线程视图空白 [#27443](https://github.com/pingdotgg/t3code/issues/27443) | |

### 2.3 用户想要什么（点赞最多的请求）

接更多 agent：Pi [#402](https://github.com/pingdotgg/t3code/issues/402)（198）、Copilot CLI [#193](https://github.com/pingdotgg/t3code/issues/193)、OpenCode、Antigravity；WSL [#192](https://github.com/pingdotgg/t3code/issues/192)；Steer / Queue 跟进模式 [#231](https://github.com/pingdotgg/t3code/issues/231)。

### 2.4 社区评价

- **喜欢的**：界面干净、免费 MIT、不加价用你自己的订阅；每轮的检查点和 diff；线程在桌面、网页、手机之间同步；一个界面切换 Claude、Codex、Cursor 等。（[Flavio Copes](https://flaviocopes.com/t3-code/)、[Continuum](https://continuumcode.ai/guides/t3-code-review/)、[Paralect](https://www.paralect.com/stack/t3-code)）
- **批评的**：还是早期软件；只用一个 provider 的人收益不大（[Continuum](https://continuumcode.ai/guides/t3-code-review/)）；遥测事件（[MindStudio](https://www.mindstudio.ai/blog/t3-code-telemetry-controversy/)、[EveryDev](https://www.everydev.ai/p/tool-t3-code-v0111-sends-hashed-openai-and-claude-account-ids-at-first-launch)）；对创始人的个人好恶也带进了讨论（HN 上有人身攻击式的评论）。
- star 增长很大部分来自 Theo 本人的影响力（YouTube/X）。

### 2.5 特色和优势

1. **结构化**：每轮检查点 + diff 面板，线程有完整历史，能跨设备继续（对应它的事件存储 + outbox，见 deep dive）。
2. **远程和手机**：T3 Connect、链接多个环境、iOS/Android app。
3. **代码质量**：Effect 分层、lint 规则多、外部 PR 严格把关。
4. **多 provider 并行审阅**：同一个任务交给几个 agent 同时审阅。

## 3. Orca

### 3.1 贡献规则

[.github/CONTRIBUTING.md](https://github.com/stablyai/orca/blob/main/.github/CONTRIBUTING.md) 是常规的欢迎式规则：要求跨平台（macOS、Linux、Windows）、本地和 SSH 远程都要能用、对 agent 保持中立。没有 T3 那样的拒绝清单。外部 PR 占比低（30%），主要靠核心团队（约 6–8 人）推进。

### 3.2 确定的问题

| 类别 | 例子 | 说明 |
| --- | --- | --- |
| **性能和内存（最大的问题）** | 突然很慢、打 4 个字等 2–5 秒 [#6795](https://github.com/stablyai/orca/issues/6795)；常常卡住 [#16038](https://github.com/stablyai/orca/issues/16038)；RAM/CPU 高 [#10928](https://github.com/stablyai/orca/issues/10928)；主线程卡 47.5 秒、1.7 万次 git 进程 [#53209](https://github.com/stablyai/orca/issues/53209)；终端 daemon 每个进程涨到 300–400 MB 不释放 [#12728](https://github.com/stablyai/orca/issues/12728)；Codex 失败后循环重启、每秒泄漏 26 MB [#19768](https://github.com/stablyai/orca/issues/19768)；终端不停输出错误时渲染进程涨到 3.4 GB [#15241](https://github.com/stablyai/orca/issues/15241) | 团队已在专门处理：「Performance 100x'd」[#43246](https://github.com/stablyai/orca/issues/43246)、内存长跑测试 PR [#51151](https://github.com/stablyai/orca/pull/51151)；有人提议换 Rust/Tauri [#53216](https://github.com/stablyai/orca/issues/53216)。原因：Electron + 每个 agent 一个 PTY + hook 进程 + git 轮询，一天能起十几万个进程 |
| **终端本身** | 韩文等输入法：最后一个字掉到下一行 [#8038](https://github.com/stablyai/orca/issues/8038) [#10343](https://github.com/stablyai/orca/issues/10343)、重复和消失 [#15192](https://github.com/stablyai/orca/issues/15192)；Option 组合字母被吞 [#20171](https://github.com/stablyai/orca/issues/20171)；全屏 TUI 滚动卡 [#16137](https://github.com/stablyai/orca/issues/16137) [#6144](https://github.com/stablyai/orca/issues/6144)；终端冒出乱码 [#13077](https://github.com/stablyai/orca/issues/13077)；Cmd+Q 在终端里无效 [#20837](https://github.com/stablyai/orca/issues/20837) | **自己做终端就要自己处理输入法、键盘、滚动**，这类 bug 很多 |
| **协作的 token 成本** | 信箱提示「You have N orchestration message」对每种消息（包括心跳、状态）都发，而且一直重复；对 LLM 协调者每次提示就是一轮，**心跳占了大部分 token** [#26767](https://github.com/stablyai/orca/issues/26767)；协作和 computer use 完不成 [#10775](https://github.com/stablyai/orca/issues/10775) | 未关闭 issue 标题里带 orchestration 的有 202 个。评测也说它的协作「还是实验性的」 |
| **通知和状态** | 不是回合结束也发通知 [#4375](https://github.com/stablyai/orca/issues/4375)；Codex 自动批准后仍误报需要注意 [#13600](https://github.com/stablyai/orca/issues/13600)；Kiro 状态判断不出 [#7693](https://github.com/stablyai/orca/issues/7693)；agent 行留在原 worktree [#10572](https://github.com/stablyai/orca/issues/10572) | hook + 读终端输出判断状态，边界情况多 |
| **安装和系统** | macOS 注册 CLI 时符号链接权限 0700、设置页 EACCES 崩溃 [#19120](https://github.com/stablyai/orca/issues/19120)；每次更新后 macOS 的完全磁盘访问权限失效 [#13921](https://github.com/stablyai/orca/issues/13921)；Windows 更新 732 MB、残留目录 [#7725](https://github.com/stablyai/orca/issues/7725) | |
| **远程和手机** | 远程主机上粘贴图片不行 [#6364](https://github.com/stablyai/orca/issues/6364)（75 条评论）；Relay 连接失败 [#16238](https://github.com/stablyai/orca/issues/16238)；手机配对失败 [#11714](https://github.com/stablyai/orca/issues/11714)；手机后台断线 [#13354](https://github.com/stablyai/orca/issues/13354) | 未关闭的 mobile 标签 246 个 |
| **积压** | 未关闭 7,096 个（T3 的 4 倍），带 os:macos 标签 649、os:Windows 446 | 发版很快，但问题积得更快 |

### 3.3 用户想要什么

多窗口 [#6074](https://github.com/stablyai/orca/issues/6074)（131）；多仓库工作区 [#1099](https://github.com/stablyai/orca/issues/1099)（124）；内嵌 VS Code [#7754](https://github.com/stablyai/orca/issues/7754)；LSP / 代码跳转 [#3035](https://github.com/stablyai/orca/issues/3035)；Jujutsu [#1082](https://github.com/stablyai/orca/issues/1082)；**每个项目用不同的 Claude 账号、限额时自动换账号** [#23227](https://github.com/stablyai/orca/issues/23227) [#20512](https://github.com/stablyai/orca/issues/20512)；自定义 agent 预设 [#2284](https://github.com/stablyai/orca/issues/2284)；Docker 沙箱 [#13665](https://github.com/stablyai/orca/issues/13665)；**介于「完全访问」和「每次询问」之间的权限模式** [#13081](https://github.com/stablyai/orca/issues/13081)；任务来源（ClickUp、Gitea、Shortcut）；更多 agent（dsh [#14323](https://github.com/stablyai/orca/issues/14323)、Junie、zcode）。

### 3.4 社区评价

- **喜欢的**：「Conductor + Ghostty 的开源版」（[Show HN](https://news.ycombinator.com/item?id=47549197)）；「第一个在 Linux 上真正好用的」；每个任务一个真实 git worktree，随时能 `cd` 进去用普通 git；同一个任务交给几个 agent、比较后留最好的；diff 上加行评论；GitHub 集成（PR 状态，靠 `gh`）；用你自己的订阅。（[DEV](https://dev.to/andrew-ooo/orca-review-the-ide-built-for-parallel-coding-agents-15df)、[OpenReplay](https://blog.openreplay.com/orca-ai-coding-ide/)、[Margrop](https://blog.margrop.net/en/post/orca-parallel-ai-agent-ide-review/)）
- **批评的**：慢、占内存（见 3.2）；不会给每个 agent 分开数据库、端口、浏览器身份，并行时会互相冲突；并行越多，人要审的越多（[OpenReplay](https://blog.openreplay.com/orca-ai-coding-ide/)、[Mark Ferree](https://markferree.substack.com/p/agent-orchestration-for-the-timid)）；SSH 要在远程机器上装 Orca 自己的程序。
- 对比文章的共识（[vibecodinghub](https://vibecodinghub.org/blog/t3-code-vs-orca)、[reposquare](https://reposquare.com/t3code-vs-orca/)、[aihubmix](https://aihubmix.com/blog/t3-code-vs-orca-do-you-need-an-app-to-run-several-coding-agents)）：**T3 Code 偏线程和远程控制，Orca 偏桌面上并排运行和审阅、能接更多 agent**。

### 3.5 特色和优势

1. **什么 agent 都能接**：因为只是在终端里跑官方 CLI，新 agent 加一个启动命令和状态识别就行（评测里数到 27–34 种）。对比 T3 每个 provider 都要写一套协议解析。
2. **agent 的画面原样可见**：用户看到的就是 Claude Code / Codex 自己的界面，功能不会落后于官方。
3. **worktree 为中心的桌面工作台**：并排、标记未读、diff 行评论、GitHub/Linear/Slack 任务来源、SSH 远程 worktree、Design Mode、手机 app。
4. **发版速度和团队投入**：每天几个版本，有专人做性能。

## 4. 两边对照

| 方面 | T3 Code | Orca | C3Code 现在的计划 |
| --- | --- | --- | --- |
| 接 agent | 结构化协议，每个 provider 一套 → **CLI 一升级就坏** | 真实终端 + hook → **接得广，但状态判断靠猜的地方多** | 照 Orca（O1–O8），bridge 留作聊天视图 |
| 历史和审阅 | 强：检查点、diff、事件存储 | 弱一些：以 worktree 和 git 为准 | 学 T3：事件存储 + outbox（A1–A5、R1–R3） |
| 性能 | 大仓库检查点超时 | 内存泄漏、进程太多、Electron 卡 | 两边的坑都要防 |
| 信任 | 遥测事件伤口碑 | 未见类似争议（全局 hook 是公开说明的） | 不读登录文件、不做默认遥测 |
| 协作 | 父子线程 | `orca` CLI + 信箱，提示太频繁费 token | `c3code` CLI + 信箱（O5） |
| 维护方式 | 一个人把关，拒绝外部功能 | 核心团队快速推进，积压多 | — |

## 5. 对 C3Code 的启示（按 ORCA-ROUTE-PLAN 和 ARCHITECTURE-PLAN 的步骤对应）

1. **O5 信箱提示**（Orca [#26767](https://github.com/stablyai/orca/issues/26767)）：只为需要处理的消息（问题、升级、完成）往终端里输入提示行；心跳和状态只进信箱、不唤醒；同一批未读只提示一次。写进 O5 的测试：发 10 个心跳，协调者终端里提示 0 次。
2. **O1 ptyd 的资源**（Orca [#12728](https://github.com/stablyai/orca/issues/12728) [#15241](https://github.com/stablyai/orca/issues/15241) [#19768](https://github.com/stablyai/orca/issues/19768)）：保留输出用固定大小的环形缓冲；agent 启动失败不自动循环重启（或有次数上限）；加一个长时间运行的内存测试（学 Orca [#51151](https://github.com/stablyai/orca/pull/51151)：跑一段时间后内存不超过基线 10%）。
3. **O4 状态判断**（Orca [#4375](https://github.com/stablyai/orca/issues/4375) [#13600](https://github.com/stablyai/orca/issues/13600)）：计划里已有「状态标明来源」；再加上自动批准后不报「需要注意」的测试。少用 git 轮询，用文件监听或在回合结束时查一次。
4. **O2 终端视图的输入法**（Orca 的韩文问题）：xterm.js 的组合输入（IME）要单独测：组合中按回车、Shift+Enter、Option 组合字符。你说过不测中文，所以用韩文或日文的组合输入做自动化测试，或者先列为已知限制，这个由你定。
5. **信任**（T3 #4123 和 11 月事件）：C3Code **永远不读 agent 的登录文件**，不做默认开启的遥测；装全局 hook 时把改了哪些文件告诉用户（计划第 4 节第 5 条已有）。写进 docs/limitations.md 或隐私说明。
6. **事件存储迁移**（T3 [#14871](https://github.com/pingdotgg/t3code/issues/14871)）：A1–A5、R1–R3 改表结构时，迁移要带上检查点、diff 和审批记录，并有测试，不学 T3 丢历史。
7. **权限模式**（Orca [#13081](https://github.com/stablyai/orca/issues/13081)）：Orca 用户也在要「完全访问」和「每次询问」之间的模式。C3Code 现有的范围检查（M6）可以作为这个中间档的基础，以后再决定。
8. **多账号**（Orca [#23227](https://github.com/stablyai/orca/issues/23227) [#20512](https://github.com/stablyai/orca/issues/20512)）：需求很强，但牵涉 Anthropic 的条款（M8 的信）。等回信后再考虑。
9. **大仓库**（T3 [#26227](https://github.com/pingdotgg/t3code/issues/26227)）：如果 C3Code 做每轮快照，要有超时后的降级（只记录 diff 统计，或跳过），不要无限重试。

## 6. 方法和局限

- issue：两个仓库按点赞数、评论数各取前 30–100 个，再按标签和标题关键词计数；GitHub 搜索接口中途限流，Orca 的部分标签计数没取到。
- PR：只看了最近合并的 300 个（T3 约 37 小时、Orca 约 19 小时），比例只代表最近的状态。
- 社区：Hacker News（Algolia 搜索）和网上评测；没找到有分量的 Reddit 讨论；很多评测文章是 SEO 内容，只采用多篇一致的说法。T3 遥测事件以 GitHub issue、HN 帖子和多篇报道一致的部分为准，Theo 本人的原话没有核对。
