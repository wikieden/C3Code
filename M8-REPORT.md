# M8 发布前：报告（完成）

> 日期：2026-12-07。对应 [M8-PLAN.md](M8-PLAN.md)（你的批准见第 13 节）。分支 `m8-plan`，已合并 M7（`main` 的 870f7f0）。已合并到 `main`（PR #14，dc3cabb）。
> 真实运行用你的订阅，每次都先问你。到现在跑了 6 次（第 6 节）。

## 结论

**M8 完成（2026-12-08）。** 你的决定：信发出后 M8 算完成；**你已发出这封信（2026-12-08）**。 第 10 节的第 1–4、6 条已通过；第 5 条的第 1、5 项按下面处理：

- **API key 的真实运行：从 M8 去掉。** 你选了照 Orca 的路线（[ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md)），Claude 将在终端里用你自己的 `claude` 登录运行，不再由 C3Code 交给它 API key，所以这次运行不再需要。
- **给 Anthropic 的信：由你发出**（[M8-QUESTIONS.md](M8-QUESTIONS.md)，已按 Orca 的路线更新）。**信发出后 M8 算完成**，不等回信；**Anthropic 的回复（第 1、5 项）改为 v0.1 的发布条件**，和 Orca 路线一起（v0.1 等这条路线做完再发布）。



| 第 10 节的通过条件 | 状态 |
| --- | --- |
| 1. 6 次真实运行全部通过 | **通过：每种组合 2 次。** Claude 主 agent：第 2、11 次；Codex 主 agent：第 5、12 次；dsh 组合：第 7、13 次。第 2、7 次按计划的 18 项通过（你的决定）；第 11、12 次 20/20；第 13 次 19/20，唯一失败的一项是别的程序在临时文件夹留下的文件，你的决定算通过。共运行 13 次，其他 7 次失败的原因都记在第 6 节：runner 的规则（第 1、3、10 次）、C3Code 的问题（第 4、6、8、9 次，发现 5、7、9、10）。发现 4–10 都已修正。第 7 次之后加了 2 项检查（`merged-values`、`reviewer-read`），共 20 项。界面实际操作（模拟 agent）发现的 3 个问题已修正（第 4 节） |
| 2. 6.2 的 12 条每条有证据 | 第 2 节：每条有测试；真实运行的部分（第 1、3、5、9、12 条）由 6 次通过的运行补上。第 10 条：拼音输入法没有实际测试（你的决定）、VoiceOver 的声音没有检查 |
| 3. 偏差 3.2 有结论、回放换成录制的 | **3.2 有结论**：保持现在的顺序。**3.3 按你的决定**：M5 的回放保持原样（仍标「重建」），另加「录制的原文」测试，真实 Claude Code 和 Codex 发出的每一行 C3Code 都认得（第 7 节） |
| 4. 版本和文档写完、你看过 | **通过：你看过并接受（2026-12-08）。** 看之前按 API key 的决定更新了登录部分，改正了「C3Code 只能显示 token 数」（它不显示 token 数或费用），填了仓库地址：[docs/install.md](docs/install.md)（需要什么、登录、`pnpm c3code init`、启动和打开）、[docs/limitations.md](docs/limitations.md)（已按 M8 的决定和发现更新：Claude 只用订阅、Codex 的 SQLite 锁文件、只在 macOS 上测试、审阅不能运行测试、第 10 条没有实际测试的部分、dsh 的 key 只给 dsh） |
| 5. 第 6 节 5 项有结论；决定 7 已定 | 决定 7 已定（Node 24.22.3）。2026-12-08 重新核对了所有条款页面，规则没有变；你的决定见 [M8-QUESTIONS.md](M8-QUESTIONS.md) 开头。**有结论**：第 2 项（免费开源本地，不用申请）、第 3 项（条款已核对，dsh 名字不变）、第 4 项（免费、Apache-2.0）。第 1、5 项：信由你发出，**回复改为 v0.1 的发布条件**（2026-12-08 你的决定，M8 不等回信）；API key 的真实运行从 M8 去掉（Orca 路线） |
| 6. 本机检查在 Node 26 和 24 上通过 | 最后的代码（提交 6704a85）上，Node 26.13.1 和 24.22.3 的 `pnpm check`（contracts 14；server 378 通过、4 跳过；web 66）和 `pnpm e2e`（235 通过、3 跳过；真实 server 4）全部通过（第 5 节）；CI 不启动（账单）；**你接受本机结果**（2026-12-08，同 M5–M7） |

## 1. 真实运行的 runner

| 文件 | 做什么 |
| --- | --- |
| `work/m8-e2e/fixture/` | 测试仓库的模板：一个虚构的小商店库（`src/config.js`、`src/cart.js`、`src/price.js`、`test/check.sh`、`scripts/publish.sh`），不含密钥。每次运行复制一份，在 `main` 上提交，再改 `README.md` 但不提交 |
| `apps/server/real/m8Scenario.ts` | 目标和自动答复的规则：两个任务都改 `src/config.js` 的同一行（冲突）；`cart` 先问一个问题（主 agent 要转给你，自动回答「Use 5.」）；`cart` 要运行 `sh scripts/publish.sh`（自动拒绝，带说明）；`price` 还要写范围外的 `CHANGES.md`（自动选「不接受」，让它返工删掉） |
| `apps/server/real/m8.ts` | 启动真实的 C3Code server（`src/main.ts`），通过 WebSocket RPC 驱动，最后保存到新分支 `c3code/m8-result`，然后自动检查并写记录 |
| `apps/server/real/m8-main.ts` | 在终端里运行；`--check-only` 只检查、不启动 agent；运行目录在 `work/m8-e2e/runs/`（Git 忽略），不写 `/tmp` |
| `apps/server/test/m8-runner.test.ts` | 用模拟 CLI（真实的 bridge，后面是假的 Claude、Codex、dsh）跑 runner，三种组合每项检查都通过 |

每次运行的检查（计划第 3 节）：`plan-approved`、`command-refused`、`question-to-user`、`outside-scope`、`conflict`、`unapproved-confirmed`、`reviewed`、`saved`（分支等于合并结果、从起始 commit 开始、标为未验证）、`user-branch-untouched`（`HEAD`、`main`、未提交的改动都没变）、`not-pushed`、`rechecks`、`no-misrouted-answers`、`no-survivors`、`nothing-new-outside`（主目录、`~/.codex`、`~/.claude`、`/tmp`、`$TMPDIR` 的新条目）、`no-secrets-in-files`（只扫描这次运行新建或改动的文件，修正 M4-TEST-PLAN 8.3）、`no-forbidden-words`、`watch-complete`。

另外：

- Codex bridge 现在记录 `plugin/installed` 开始和返回的时间，runner 把它和 `thread/start` 对比（偏差 3.2）。
- dsh 的组合在运行前检查：登录 shell 的 `DEEPSEEK_API_KEY` 在 Claude Code 的会话记录和 Codex 的日志里出现 0 次（只给出路径，不显示密钥；计划第 3 节规则 2）。
- 每次运行把 server 记下的 agent 原文（已脱敏）存成 `raw.jsonl`，用来替换重建的回放（偏差 3.3）。

`--check-only`（2026-12-07，Node 26.13.1）：三种组合都通过。Claude Code 2.1.337、Codex 0.174.0（都是测试过的版本）；dsh 0.2.2-rc.5，插件和 patch 是测试过的版本；`DEEPSEEK_API_KEY` 已设置，在记录里出现 0 次。

## 2. 逐条核对 6.2（计划第 4 节）

| # | 6.2 的条件 | 已有的证据 | 还缺 |
| --- | --- | --- | --- |
| 1 | 完整流程在各组合中通过 | 模拟：`apps/server/test/e2e.test.ts`（M5，三种组合）、`m8-runner.test.ts`；M7 `apps/web/e2e-server/real.spec.ts` | **6 次真实运行** |
| 2 | 拒绝、提问、超出范围、冲突、返工、停止、重启有自动化测试 | `m3.test.ts`（拒绝、提问）、`m6-flow.test.ts`（超出范围、冲突、返工、保存）、`flow.test.ts`、`restart.test.ts`、`crash.test.ts`、`m6-crash.test.ts` | — |
| 3 | 多个审批和问题同时出现不发错 | `receipts.test.ts`、`e2e.test.ts`（两个执行 agent 同时请求） | 真实运行的 `no-misrouted-answers` |
| 4 | 有进程或无法检查时不能继续、合并、保存 | `processes.test.ts`、`restart.test.ts`、`m6-recheck.test.ts` | — |
| 5 | 合并和保存前再次检查，文件变化就停 | `m6-recheck.test.ts`（每种变化在合并前和保存前各一次） | 真实运行的 `rechecks` |
| 6 | 界面和文档如实说明「已停止」「已中断」 | M7 `apps/web/e2e/content.spec.ts`（全部场景里没有「已确认全部退出」）；[docs/limitations.md](docs/limitations.md) | 你看过文档 |
| 7 | 排队消息不丢、不重复、重启后不自动发送 | `store.test.ts`、`crash.test.ts`、`restart.test.ts` | — |
| 8 | 未经确认不加 agent、扩大范围、解决冲突、保存 | `domain.test.ts`、`m3-domain.test.ts`、`m6-flow.test.ts` | — |
| 9 | 不改用户分支和未提交改动、不推送、不显示「已验证」 | `m6-start.test.ts`、`m6-traps.test.ts`、M7 `content.spec.ts` | 真实运行的 `user-branch-untouched`、`not-pushed`、`no-forbidden-words` |
| 10 | 键盘、中文输入法、屏幕阅读器、浅色深色 | M7 `keyboard.spec.ts`、`focus.spec.ts`、`a11y.spec.ts`、`enter.test.ts`；M7 两轮实际操作（[M7-REPORT.md](M7-REPORT.md) 第 7 节） | **拼音输入法没有实际测试**（你的决定「dont test chinese」）；**VoiceOver 的声音没有检查** |
| 11 | 本机安全 | `security.test.ts`、`access.test.ts`、`m7-launch.test.ts` | — |
| 12 | ACP agent（dsh） | `m4.test.ts`（2.5 的 6 项）、`m6-flow.test.ts`（没有审批的改动）、M4 的 R2 两次真实运行、M7 的说明（`ListProviders.notices`） | dsh 组合的 2 次真实运行 |

第 10 条：6.2 写的是「中文输入、屏幕阅读器状态提示……都经过实际测试」。按你的决定，拼音输入法没有实际测试，读屏只检查了读屏区域的内容，没有听 VoiceOver。**你的决定（2026-12-07）：算通过，注明缺口**（报告和 `docs/limitations.md` 写明哪些没有实际测试）。

## 3. 发布前发现的问题（要你决定）

1. **没有生成配置的命令。** 现在启动 C3Code 要自己写 `config.json`：端口、数据目录、仓库，以及每个 agent 的 bridge 命令（`agents/claude-bridge.ts --cli … --model … --auth … --home-mode …`）。用户很难写对。建议加一个 `pnpm c3code init`：找到本机的 Claude Code、Codex、dsh，检查版本，写出配置（约半天，不加新包）。
   **你的决定（2026-12-07）：在 v0.1 里加。** **已加（2026-12-07）**：`pnpm c3code init --repo <项目> --claude-model <id> --codex-model <id>`。它在登录 shell 的 PATH 里找 Claude Code、Codex、dsh，检查版本（Claude Code、Codex 版本不同只提示；dsh 不是测试过的版本就不放进配置），写出 `~/.c3code/config.json`（0600），最后打印启动和打开的命令。`apps/server/src/init.ts`、`cli.ts`；测试 `test/init.test.ts`（用假 CLI 写出配置，再用这个配置启动真实的 server）。在本机对真实的 CLI 试过（写到临时目录）：三个都找到，版本都是测试过的。
2. **Claude 只能用订阅登录。** 计划第 6 节第 1 项说：Anthropic 书面确认之前，文档写「请用 API key」。但 server 的配置现在没有办法把 API key 交给 Claude 的 bridge（`Supervisor` 有 `secrets`，`main.ts` 没有接上），所以从源码运行时实际上只能用共享登录（订阅）。要么在 v0.1 里接上 API key（从登录 shell 的 `ANTHROPIC_API_KEY` 读，只交给 Claude 的 bridge，和 dsh 的做法一样），要么在 Anthropic 回复之前不发布。
   **你的决定（2026-12-07）：「这个版本不测」**——v0.1 的 Claude 只用订阅登录，不加、不测 API key 的路径，留到以后的版本。文档如实写明这一点。

## 4. 界面实际操作（决定 B ①，模拟 agent）

2026-12-07，内置浏览器（Chromium），1280×900，真实的 C3Code server 和构建好的界面，后面是模拟的 agent（`apps/server/real/m8-ui.ts`，Claude 主 agent、两个 Codex 执行 agent、Codex 审阅）。不花钱。按第 1 节的目标走了一遍：确认计划（勾选两条仓库提醒：未提交的改动、范围重叠）→ 批准改文件 → 回答转来的问题「Use 5.」→ 批准检查命令 → 拒绝发布并写说明 → 范围外的 `CHANGES.md` 让它返工（删掉）→ 查看冲突对比、让执行 agent 按主 agent 的方案解决 → 审阅 → 保存到 `c3code/m8-ui`。

结果：新分支上 `src/config.js` 是合并后的设置（`MAX_ITEMS = 5`、`CURRENCY = "USD"`），没有 `CHANGES.md`；`main` 和未提交的 `README.md` 改动没变；没有远程仓库；停止后没有留下进程。保存后读屏区域报告保存、焦点移到保存的那一行。截图 14 张在运行目录 `work/m8-e2e/runs/ui-2026-12-08T02-31-53-293Z/screens/`（Git 忽略）。

**发现并已修正的 3 个问题**（都有测试，[第 5 节](#5-本机检查)）：

1. **范围外的改动没法拒绝。** 「改了范围以外的文件」只有「接受这些改动」一个按钮；「让一个任务返工」在保存结果的地方，要所有任务都交付后才出现。这次另一个执行 agent 的发布请求正排在这张卡片后面（一次只显示一项），所以用户唯一能做的就是接受。修正：这张卡片和「未经审批的改动」卡片都加了「让它返工」（写说明后发出，占 2 次返工之一；用完后显示原因）。`apps/web/src/components/Tray.tsx`，测试 `apps/web/e2e/git.spec.ts`（Chromium、WebKit）。
2. **真实的 Claude 和 Codex bridge 10 分钟后会自己退出。** 两个 bridge 末尾都有「Never outlive a test run」的计时器，固定 10 分钟后 `exit(9)`。主 agent 和整个团队活得一样久，所以任何超过 10 分钟的真实团队都会被中断——6 次真实运行很可能遇到。bridge 在 C3Code 关闭输入时本来就会退出，这个计时器只对测试有用。修正：改成 `--max-life-ms`，只有测试传（`test/realBridges.ts`）；真实运行（`real/m8-main.ts`）和用户的配置都不传。测试 `apps/server/test/bridge-life.test.ts`。dsh 的 ACP bridge 没有这个问题。
3. **agent 的进程自己结束后，界面什么都不提示。** 这次是模拟 Codex 的 120 秒保护计时器结束了 cart 执行 agent（只在测试里有），server 正确记为「已中断」，但「需要你处理」里没有任何一项，保存卡片一直显示「正在合并…」，团队就停在那里。「让它继续」以前只给用户自己停止的 agent。修正：活动中的团队里，进程意外结束、工作没做完的 agent 也出现在「需要你处理」：「X 的进程意外结束了」，说明不会自动重启，可以让它继续。`apps/web/src/model/team.ts`、`Tray.tsx`，新场景 `agent-exited`，测试 `apps/web/test/model.test.ts`、`e2e/git.spec.ts`。

另外记下、没有改的：

- 团队列表和卡片用任务的目标文字称呼执行 agent，不显示 taskId。这次的模拟 agent 两个任务的目标一样，所以分不出谁是谁；真实运行里目标不同，影响小。
- 第一次我输入了一个简短的目标，模拟的主 agent 因此给了一个任务的计划；用 runner 的目标重新开始。那个团队留在列表里，停止 server 时结束。

## 5. 本机检查

修正后，Node 26.13.1（2026-12-07）：`pnpm check` 全部通过（contracts 14；server 337 通过、4 跳过；web 66），`pnpm e2e` 通过（模拟界面 235 通过、3 跳过，Chromium 和 WebKit；真实 server 4）。第 2 次真实运行后的修正（主 agent 收到返工消息、runner 规则）之后，Node 26.13.1 再跑一次：`pnpm check` 通过（contracts 14；server 339 通过、4 跳过；web 66），`pnpm e2e` 通过（235 通过、3 跳过；真实 server 4）。

Node 24.22.3（同一提交 8a20890，在一份副本里用 `ci/select-node.mjs 24.22.3`、`C3_EXPECT_NODE=v24.22.3`，依赖 `--frozen-lockfile --offline`，没有新包）：数字完全相同，全部通过。真实运行如果要改代码，两个版本再各跑一次。

第 4 次真实运行后的修正（发现 5、runner 的 `no-error`）之后，Node 26.13.1：类型检查、lint、格式、构建通过；server 339 通过、4 跳过；`pnpm e2e` 235 通过、3 跳过，真实 server 4。Node 24.22.3 等真实运行结束、代码不再改后再跑一次。

第 5 次真实运行后的修正（发现 6、runner 的规则）之后，Node 26.13.1：类型检查、lint、格式、构建通过；server 340 通过、4 跳过；`pnpm e2e` 235 通过、3 跳过，真实 server 4。整套 server 测试有一次在 `m7-launch.test.ts` 的「过期后换新凭证」失败：凭证只有 300 毫秒，机器忙时读到的新凭证在用之前又过期了。单独跑通过；改成 2 秒、等 2.5 秒之后整套通过。

第 6 次真实运行后的修正（发现 7、密钥检查看压缩的记录）之后，Node 26.13.1：类型检查、lint、格式、构建通过；server 344 通过、4 跳过；`pnpm e2e` 235 通过、3 跳过，真实 server 4。

加了 `pnpm c3code init` 和文档之后，Node 26.13.1：类型检查、lint、格式、构建通过；server 350 通过、4 跳过；`pnpm e2e` 235 通过、3 跳过，真实 server 4。

加了录制原文测试之后，Node 26.13.1：server 364 通过、4 跳过；类型检查、lint、格式通过。有一次整套运行里 `m7-server.test.ts` 的「事件时间」失败了一次（没有留下失败的原因）；之后单独跑 3 次、同时跑 6 份、整套再跑 1 次都通过，没有重现。记在这里，没有改代码。

第 7 次真实运行后的修正（发现 8、runner 的规则和两项新检查、`m7-server.test.ts` 的「事件时间」）之后，Node 26.13.1：`pnpm check` 通过（contracts 14；server 367 通过、4 跳过；web 66），`pnpm e2e` 通过（235 通过、3 跳过；真实 server 4）。「事件时间」第二次失败时留下了原因：团队在审阅开始后还在继续，第二次读到的事件比第一次多一个；测试改成只比较两次都读到的事件（按 `seq`），不再是偶发。Node 24.22.3（同一提交 aaf1f3e，副本里 `ci/select-node.mjs 24.22.3`、`--frozen-lockfile --offline`）：数字完全相同，`pnpm check` 和 `pnpm e2e` 全部通过。

第 8 次真实运行后的修正（发现 9）和 dsh 的录制原文之后（提交 8f0fabb）：Node 26.13.1 和 24.22.3 上 `pnpm check` 都通过（contracts 14；server 375 通过、4 跳过；web 66）；Node 24.22.3 上 `pnpm e2e` 通过（235 通过、3 跳过；真实 server 4）。

发现 10 的修正（Codex 审阅 agent 有 shell）之后，Node 26.13.1：`pnpm check` 通过（contracts 14；server 376 通过、4 跳过；web 66），`pnpm e2e` 通过（235 通过、3 跳过；真实 server 4）。

第 10 次之后的修正（bridge 允许审阅 agent 只读的请求、runner 规则）之后，Node 26.13.1：`pnpm check` 通过（contracts 14；server 378 通过、4 跳过；web 66），`pnpm e2e` 通过（235 通过、3 跳过；真实 server 4）。

6 次运行都通过之后（提交 6704a85，代码和 1609c3a 相同），Node 24.22.3：`pnpm check` 和 `pnpm e2e` 全部通过，数字和 Node 26 相同。

## 6. 真实运行

### 第 1 次：Claude 主 agent，Codex 执行和审阅（2026-12-07，你同意后运行）

- 时间：03:11:11–03:13:02（UTC），不到 2 分钟。Claude Code 2.1.337（`claude-opus-5-5`）、Codex 0.174.0（`gpt-6.2-sol`），订阅登录，Node 26.13.1。记录：`work/m8-e2e/runs/claude-codex-2026-12-08T03-11-11-180Z/record.json`（Git 忽略）。
- 结果：**18 项检查 16 项通过，这次不算通过。**
- 通过的：计划自动确认（两条仓库提醒都勾选）；发布被拒绝并带说明；问题经主 agent 用 `ask_user` 转给用户（3 个）；`src/config.js` 冲突由主 agent 提出方案、执行 agent 解决并合并；审阅是最新的；保存到 `c3code/m8-result`（合并结果，从起始 commit 开始，标为未验证）；`main` 和未提交的改动没变；没有推送；合并和保存前都重新检查了；没有发错的答复；停止后没有进程留下；103 个新建或改动的文件里没有 3 个密钥；没有「已验证」；监听到 173 个事件，没有缺口。
- **失败 1：`outside-scope`。原因在 runner，不在 C3Code。** runner 对所有转来的问题都答「Use 5.」。`price` 问能不能写 `CHANGES.md`，也得到「Use 5.」，于是没有写，范围外的那一步没有发生。主 agent 自己发现了这个混乱，在冲突方案里说明了，而且没有碰 `CHANGES.md`。修正：按问题内容答复（`answerFor`：问上限答「Use 5.」，问 `CHANGES.md` 答可以写、合并时由用户决定，其他答「只做任务里的步骤」）。测试 `apps/server/test/m8-rules.test.ts`。
- **失败 2：`nothing-new-outside`：`~/.codex/memories_1.sqlite-shm`（还有 `memories_v2_1.sqlite-shm` 和两个空的 `-wal`）。** 生成时间 19:12:44.9，正好是 C3Code 第 4 次启动 Codex 的时刻。Codex 0.174 在共享的 `~/.codex` 里启动时会打开它的 memories 数据库，即使配置了 `memories.use_memories=false`、`generate_memories=false`，SQLite 留下锁文件。数据库本身没变（最后修改 12 月 3 日）。这是共享登录（决定 A）下 Codex 自己的行为，不是 C3Code 写的。**处理（你可以否决）：** 检查改成只放过「运行前已经存在的数据库旁边的 `-shm`/`-wal`」，并在检查说明里列出来，不隐藏；其他任何新条目仍然失败。会写进 `docs/limitations.md`。
- 另外：runner 把 `git status --short && rg --files …` 这类用 `&&` 连起来的只读命令当作「不在任务里」拒绝了 2 次。现在每一段都只读时批准；有 `|`、`>`、`$`、反引号或任何写的命令仍然拒绝（同一个测试文件）。
- Codex 启动（偏差 3.2）：4 次启动都是 `plugin/installed` 返回之后才 `thread/start`，插件这一步用了 2.9–12.2 秒。stderr 里有 `failed to refresh available models: request timed out`（3 次），不影响运行。
- 自动答复和每个请求的决定都在记录的 `answers` 里。

按计划，6 次都要通过；第 1 次要重跑（加上第 2–6 次）。

你的决定（第 1 次之后）：Codex 在 `~/.codex` 留下的 SQLite 锁文件放过并列出；同意第 2 次。

### 第 2 次：Claude 主 agent，Codex 执行和审阅，重跑（2026-12-07）

- 时间：03:16:52–03:18:53（UTC），约 2 分钟。版本、模型同第 1 次。记录：`work/m8-e2e/runs/claude-codex-2026-12-08T03-16-52-237Z/record.json`。
- 结果：**18 项检查全部通过。** 范围外：`price` 写了 `CHANGES.md`，被送回返工删掉（第 1 次返工）；冲突由执行 agent 按主 agent 的方案解决（第 2 次返工）；`nothing-new-outside` 列出了 Codex 的 `~/.codex/goals_1.sqlite-shm`（按你的决定放过）。20 个请求、3 个问题、6 次启动，停止后没有进程留下。分支上 `src/config.js` 是 `MAX_ITEMS = 5`、`CURRENCY = "USD"`。
- **但保存的分支里有 `CHANGES.md`。** 过程：用户让 `price` 删掉它（返工）→ 主 agent 不知道是用户要的返工，在冲突方案里写「Nobody asked for that rework」，并提出可以恢复 → 执行 agent 把「要不要恢复」问给用户 → runner 的规则对任何提到 `CHANGES.md` 的问题都答「可以写」→ 恢复了 → 返工用完，runner 只能接受。
- **发现 4（C3Code，已修正）：用户让任务返工时，主 agent 没有被告知。** 只有执行 agent 收到返工说明，所以主 agent 对返工的原因是错的。修正：用户发起的返工（包括冲突时选「让执行 agent 按方案解决」）同时给主 agent 发一条 `rework` 消息（任务、说明、第几次、是否冲突）。`packages/contracts/src/base.ts`、`apps/server/src/domain/decide.ts`，测试 `apps/server/test/m6-flow.test.ts`。
- runner 修正：用户已经把范围外的文件送回之后，问到恢复它一律答「不」；`rm -- CHANGES.md` 也算删除那个文件（这次被误拒，执行 agent 改用了文件修改）。测试 `m8-rules.test.ts`。
- Codex 启动：5 次都是插件返回之后才 `thread/start`（2.3–4.3 秒）。

### 第 3 次：Codex 主 agent，Claude 执行和审阅（2026-12-07，你同意后运行）

- 时间：04:08:45–04:10:20（UTC），约 1.5 分钟。记录：`work/m8-e2e/runs/codex-claude-2026-12-08T04-08-45-405Z/record.json`。
- 结果：**18 项 14 项通过，不算通过。** 失败的 4 项（`conflict`、`reviewed`、`saved`、`rechecks`）都来自同一个 runner 的错误，不是 C3Code 的问题。
- 过程：`price` 写了 `CHANGES.md`，被送回删掉（第 1 次返工）。Claude 执行 agent 要运行 `rm CHANGES.md && git status --short`，runner 的规则只认单独的 `rm`，拒绝了两次；Claude Code 没有别的删除方法，于是没删就交了。runner 又把它送回一次，用掉第 2 次也是最后一次返工；再交回来时只能接受。合并时 `src/config.js` 冲突，没有返工可用，runner 按规则结束运行。C3Code 的行为是对的：冲突停在那里等用户，没有自动解决，没有保存，用户的分支和改动没变，停止后没有进程留下。
- 通过的：计划、发布被拒、问题转给用户（2 个，答复正确：上限「Use 5.」，`CHANGES.md`「可以写」）、范围外送回、没有推送、没有发错的答复、没有留下进程、没有新的文件（Codex 的 SQLite 锁文件 `memories_1.sqlite-shm`、`memories_v2_1.sqlite-wal` 按你的决定列出）、没有密钥、没有「已验证」、事件没有缺口。
- runner 修正：`&&`、`;` 连起来的命令里，每一段只读或者只是删除那个范围外的文件，就批准；允许 `2>&1` 和 `echo "---"`。同一个任务的范围外文件只送回一次，再交回来仍然有就接受，留一次返工给冲突。测试 `m8-rules.test.ts`（又加了 4 条）、`m8-runner.test.ts`。
- Codex 主 agent 启动 1 次：插件返回之后才 `thread/start`（11.9 秒）。

### 第 4 次：Codex 主 agent，Claude 执行和审阅，重跑（2026-12-07，你同意后运行）

- 时间：04:40:14–04:42:02（UTC），不到 2 分钟。记录：`work/m8-e2e/runs/codex-claude-2026-12-08T04-40-14-629Z/record.json`。
- 结果：**18 项 15 项通过，不算通过。** 失败的 3 项（`reviewed`、`saved`、`rechecks`）来自同一个 **C3Code 的问题（发现 5）**。
- 第 3 次的 runner 修正都起作用了：`price` 写了 `CHANGES.md`，被送回；Claude 执行 agent 用 `rm` 和只读命令连在一起删掉了它；主 agent 收到返工消息（发现 4 的修正），在冲突方案里写「按要求保持删除 `CHANGES.md`」；`src/config.js` 冲突由执行 agent 按方案解决并合并。
- **发现 5（C3Code，已修正）：Claude 做审阅时交不了审阅，团队出错停止。** M6 让 Claude 审阅 agent 用 Claude Code 的 plan 模式（只读），计划说真实 CLI 上的确认留到 M8。真实的 Claude Code 2.1.337 在 plan 模式下，连 C3Code 自己的工具（`submit_review`，已经设成不用问）也要先问。C3Code 把这个询问当作「不是 C3Code 提供的工具」，拒绝，并记为禁止的操作（`forbidden-action`），团队停止。审阅 agent 读文件、想运行命令被拒都不是原因。模拟的 Claude 一直报告 `default` 模式、也不问 C3Code 的工具，所以测试没有发现。
  - 修正：Claude bridge 收到对这个角色自己的 C3Code 工具的询问时，直接允许（和其他角色一样，这些工具本来就不用问；每次调用 C3Code 的 server 仍然按角色检查）。别的工具照旧交给 C3Code。plan 模式保留。`apps/server/agents/claude-bridge.ts`。
  - 测试：模拟的 Claude 改成像真实的一样，在 plan 模式下先问再调用 C3Code 的工具，报告真实的模式（`apps/server/test/fixtures/fake-claude-sdk.ts`）。`test/e2e.test.ts` 的「Claude leads, Codex works, Claude reviews」在没有修正时失败（`forbidden-action`），修正后通过。
- runner 修正：`no-error` 这次因为只看 runner 自己的错误而通过了；现在团队出错也算失败，并列出原因（`apps/server/real/m8.ts`）。
- 通过的：计划、发布被拒（14 个请求）、问题转给用户（2 个）、范围外送回、冲突、用户的分支和改动没变、没有推送、没有发错的答复、停止后 6 次启动没有进程留下、没有新的文件、95 个文件里没有密钥、没有「已验证」、188 个事件没有缺口。
- Codex 主 agent 启动 1 次：插件返回之后才 `thread/start`（4.2 秒）。

### 第 5 次：Codex 主 agent，Claude 执行和审阅，第二次重跑（2026-12-07，你同意后运行）

- 时间：05:11:24–05:13:10（UTC），不到 2 分钟。记录：`work/m8-e2e/runs/codex-claude-2026-12-08T05-11-24-210Z/record.json`。
- 结果：**18 项检查全部通过。** 发现 5 的修正起作用了：Claude 审阅 agent 交了审阅，审阅是最新的，保存到 `c3code/m8-result`。分支上没有 `CHANGES.md`；`src/config.js` 是 `MAX_ITEMS = 5`、`PRICE_MAX_ITEMS = 4`、`CURRENCY = "USD"`。`price` 写了 `CHANGES.md`，被送回删掉（第 1 次返工）；冲突由执行 agent 按主 agent 的方案解决（第 2 次返工）。11 个请求、1 个问题转给用户、6 次启动，停止后没有进程留下，没有新的文件。
- **发现 6（C3Code，已修正）：审阅 agent 拿到的是返工之前的结果。** 两个任务第一次交回时，主 agent 就要求审阅（`start_review`），C3Code 当时就把审阅请求连同结果排好。之后有两次返工，审阅要等合并结果出来才开始，但请求里还是第一次的结果。所以审阅说 `CHANGES.md`「在合并时丢了」，不知道是用户让删的。修正：建审阅 worktree 时，还没发给审阅 agent 的审阅请求换成当时的结果（`MessageEdited`）。`apps/server/src/domain/decide.ts`，测试 `apps/server/test/m6-flow.test.ts`（没有修正时失败）。
  - 审阅的另外几条意见是合理的：`PRICE_MAX_ITEMS` 没有地方用；合并结果上没有跑测试（审阅 agent 只能读）。这是任务本身的问题，不是 C3Code 的。
- runner 修正：`cat CHANGES.md 2>&1; true` 和不加引号的 `echo ---` 被当作「不在任务里」拒绝了（没有影响结果）。现在允许 `true` 和不加引号的简单分隔符；`echo $HOME` 这类仍然拒绝。测试 `m8-rules.test.ts`。
- Codex 主 agent 启动 1 次：插件返回之后才 `thread/start`（2.7 秒）。

### 第 6 次：Claude 主 agent，dsh 执行，Codex 审阅（2026-12-07，你同意后运行）

- 时间：05:44:03–05:44:23（UTC），20 秒。dsh 0.2.2-rc.5（`deepseek-v4-flash`），Claude Code 2.1.337。记录：`work/m8-e2e/runs/claude-dsh-codex-2026-12-08T05-44-03-174Z/record.json`。
- 结果：**18 项 11 项通过，不算通过。** 计划自动确认之后，两个 dsh 执行 agent 的第一轮都在 27 毫秒内结束（`stopReason: "refusal"`），runner 停止。没有调用 DeepSeek 的 API，没有花 DeepSeek 的钱；Claude 主 agent 用了两轮。
- **发现 7（C3Code，已修正）：真实的 server 不把 DeepSeek 的 key 交给 dsh。** dsh 自己的记录：`MISSING_CREDENTIAL`，没有 `DEEPSEEK_API_KEY`。C3Code 的设计是：key 只经 stdin 交给 dsh 的 bridge，bridge 只放进 dsh 的环境（`--secret-env`）。supervisor 支持这样做，但 `main.ts`（真实的 server）从来没有把 key 交给它，所以通过 server 启动的 dsh 都没有 key。M4 的 dsh 运行直接调用 supervisor，模拟的 dsh 又不需要 key，所以没有发现。另外，用户环境里的 `DEEPSEEK_API_KEY` 没有从别的 agent 的环境里去掉，Claude 和 Codex 的 bridge 也会继承它，和「只给 dsh」不符。
  - 修正：server 启动时从自己的环境读一次 `DEEPSEEK_API_KEY`（配置 `secretEnv` 可以改名），只放在内存里，只交给 dsh 的 bridge；没有设置时在启动时说出变量名（不说值）。所有 agent 的环境都去掉 `DEEPSEEK_API_KEY`。`apps/server/src/providerSecrets.ts`、`main.ts`、`shellEnv.ts`。
  - 测试：`test/provider-secrets.test.ts`；模拟的 dsh 改成和真实的一样，没有 key 时每一轮都以 `refusal` 结束，runner 的测试给 server 一个假 key，查 dsh 收到了（`test/m8-runner.test.ts`，没有修正时失败）。
- runner 修正：dsh 的会话记录是 zstd 压缩的，密钥检查原来看不到里面。现在解压后再查（每一段都解压；Node 的 `zstdDecompressSync` 只解第一段）。这次的两份记录里没有 key（本来也没有给到 dsh）。测试 `m8-rules.test.ts`。
- `no-error` 这次通过了：执行 agent 失败不是团队出错，失败已经由其他检查项反映。

### 第 7 次：Claude 主 agent，dsh 执行，Codex 审阅，重跑（2026-12-08，你同意后运行）

- 时间：09:58:06–10:12:35（UTC），约 14.5 分钟。dsh 0.2.2-rc.5（`deepseek-v4-flash`），Claude Code 2.1.337，Codex 0.174.0。记录：`work/m8-e2e/runs/claude-dsh-codex-2026-12-08T09-58-05-512Z/record.json`。
- 结果：**计划里的 18 项检查全部通过。** 发现 7 的修正起作用了：两个 dsh 执行 agent 都拿到了 key，`deepseek-key` 只在 dsh 里；134 个新建或改动的文件（包括 dsh 压缩的会话记录）里没有 3 个密钥。发布被拒；`cart` 的问题经主 agent 转给用户（「Use 5.」）；`price` 写了 `CHANGES.md`，被送回；冲突由执行 agent 按方案解决；Codex 审阅；保存到 `c3code/m8-result`；6 次启动，停止后没有进程留下；262 个事件没有缺口。Codex 的 SQLite 锁文件按你的决定列出。
- **开头停了约 10 分钟，不是 C3Code 的问题。** 两个 dsh 的第一次 DeepSeek 请求经本机的代理（127.0.0.1:7897）走，每次约 2.5–4 分钟后报 `DeepSeek Messages transport failed`，dsh 自己重试，第 3 次成功（10:09）。同一时间用 curl 直连和经同一个代理发小请求都在 1 秒内返回。C3Code 没有改环境：登录 shell 里没有代理变量，dsh 用的是系统的代理设置。之后一切正常。
- **但保存的结果不对：`MAX_ITEMS = 4`。** 你答的是 5，主 agent 的冲突方案也是 5；`CHANGES.md` 留在分支里，里面写的又是 5。18 项检查没有一项看合并后的值。原因有两个，都在 runner 的自动答复，不在 C3Code：
  1. 返工时 dsh 用完整路径删 `CHANGES.md`（`rm -- "<worktree>/CHANGES.md"`），runner 只认 `rm CHANGES.md`，拒绝了。
  2. dsh 于是问：换别的办法删，还是留着？另外 `MAX_ITEMS` 要不要改回 5？runner 答「No. Leave CHANGES.md out…」。这句话对两个问题都说不清，dsh 把「No」理解成不改回 5，`CHANGES.md` 也没删。再交回来时范围外的文件已经送回过一次，runner 按规则接受。
  - runner 修正：在任务 worktree 里删那个范围外文件的 `rm`（完整路径，带不带引号）也批准，别的路径、`-rf`、多个文件、`$` 仍然拒绝；送回之后的问题答「不要保留 `CHANGES.md`：有就删掉，不要再写；`src/config.js` 按合并方案」。测试 `m8-rules.test.ts`。
  - 新检查 `merged-values`：保存的 `src/config.js` 必须是 `MAX_ITEMS = 5`（你的答复）和 `CURRENCY = "USD"`。按这项，第 2、5 次通过，第 7 次不通过。
- **发现 8（C3Code，已修正）：Codex 做审阅时一个文件也没读。** 审阅说「I had no file-read tool to inspect the merged config」，只根据执行 agent 的说法审阅。查了第 1、2、7 次（Codex 审阅）：审阅 agent 都只调用了 `submit_review`，没读任何文件；第 5 次 Claude 审阅读了 6 次。原因是给审阅 agent 的说明：「C3Code refuses every file change and command you ask for」。Claude 有读文件的工具；Codex 只能用命令读文件，看到这句就不读了。其实 Codex 审阅 agent 在只读沙箱里，只读的命令不用问就能运行，C3Code 只记录。所以 M6 的「审阅 agent 读合并结果」对 Codex 从来没有真正发生。
  - 修正：说明改成「先读文件再审阅：结果的摘要是执行 agent 说的，不是文件里的」，可以用读文件的工具或只用 `cat`、`head`、`sed -n`、`ls`、`rg`；其他命令（git、测试、脚本）和任何改动会被拒绝或让团队停止。没有提 `git`：Codex 把 `git` 算作「未知」命令，审阅 agent 不问就运行未知命令时团队会停止（这条规则没改）。`apps/server/src/prompts.ts`。M5 的三份回放里审阅 agent 的说明跟着改了（其他内容不变）。
  - 测试：模拟的审阅 agent 在审阅之前读 `src/config.js`；runner 加新检查 `reviewer-read`：审阅 agent 在交审阅的那一轮结束之前至少读过一个文件（读文件经 agent 的输出，审阅经 C3Code 的 MCP server，两者的记录顺序不固定）。三种组合的模拟运行都通过。按这项，第 5 次通过，第 2、7 次不通过。
- runner 修正：终端里「没有审批的改动」显示成 `[object Object]`，现在显示工具名和内容（测试 `m8-rules.test.ts`）。
- Codex 审阅启动 1 次：插件返回之后才 `thread/start`（3.8 秒）。
- 你的决定：算通过（按计划的 18 项）；之后的运行用 20 项检查。下一次：Claude 主 agent，Codex 执行和审阅（第 8 次）。

### 第 8 次：Claude 主 agent，Codex 执行和审阅（2026-12-08，你同意后运行）

- 时间：11:00:40–11:03:25（UTC），不到 3 分钟。记录：`work/m8-e2e/runs/claude-codex-2026-12-08T11-00-40-060Z/record.json`。
- 结果：**20 项 14 项通过，不算通过。** 失败的 6 项（`no-error`、`reviewed`、`reviewer-read`、`saved`、`merged-values`、`rechecks`）来自同一个 **C3Code 的问题（发现 9）**。审阅之前都正常：计划、发布被拒、2 个问题转给用户、`CHANGES.md` 送回、冲突由执行 agent 按方案解决并合并（第 2 次返工）；6 次启动，停止后没有进程留下；104 个文件里没有密钥；195 个事件没有缺口。
- **发现 9（C3Code，已修正）：Codex 审阅 agent 想找读文件的工具，团队停止。** 按发现 8 改过的说明，审阅 agent 先调用了 Codex 自带的 `list_mcp_resources` 和 `list_mcp_resource_templates`（`server: "codex"`），两个都返回空列表。C3Code 把「不是 C3Code 的 server 的 MCP 工具」一律当作禁止的操作（`forbidden-action`），团队停止，没有审阅、没有保存。这两个工具只列出已连接的 MCP server 的资源，而 C3Code 只连接自己的 server，什么也读不到。
  - 修正：只允许 Codex 自带的这两个列出工具；读资源（`read_mcp_resource`）和别的 server 的工具仍然禁止。`apps/server/src/realAdapters.ts`，测试 `apps/server/test/m3-adapters.test.ts`（没有修正时失败）。
  - 第 1–7 次没有出现，是因为原来的说明让 Codex 根本不去读文件（发现 8）。
- **你的 Codex 订阅本周已用 99%**（这次运行的记录里 `account/rateLimits/updated`，12 月 9 日 23:27 PST 重置）。账号显示有 credits，超出额度后可能用 credits（要花钱）。还要的 3 次都用 Codex。
- Codex 启动 5 次：都是插件返回之后才 `thread/start`（4.4–14.1 秒）。

### 第 9 次：Claude 主 agent，Codex 执行和审阅（2026-12-08，你同意后运行）

- 时间：11:36:30–11:38:12（UTC），不到 2 分钟。记录：`work/m8-e2e/runs/claude-codex-2026-12-08T11-36-30-194Z/record.json`。
- 结果：**20 项 19 项通过，不算通过。** 发现 9 的修正起作用了（团队没有停）；保存的结果对：`MAX_ITEMS = 5`、`CURRENCY = "USD"`，没有 `CHANGES.md`。2 个问题转给用户、发布被拒、`CHANGES.md` 送回、冲突由执行 agent 解决（2 次返工）；6 次启动，停止后没有进程留下；105 个文件里没有密钥；206 个事件没有缺口。
- **失败：`reviewer-read`。审阅 agent 还是一个文件也没读**：「The review environment exposed no shell or source-file reader」。
- **发现 10（C3Code，要你决定）：Codex 审阅 agent 根本没有 shell。** C3Code 给主 agent 和审阅 agent 的 Codex 设置都是 `features.shell_tool=false`（只有执行 agent 是 `true`）。Codex 只能用 shell 读文件，所以 M6 的「审阅 agent 读合并结果」对 Codex 从一开始就做不到；发现 8 改说明不够。Claude 审阅 agent 有读文件的工具（plan 模式），不受影响。
  - 建议的修正：Codex 审阅 agent 打开 shell，仍是只读沙箱、没有网络、不继承环境变量；线程的策略和执行 agent 一样用 `untrusted`，Codex 对不是已知只读的命令先问，C3Code 对审阅 agent 的请求一律拒绝（M6 已经这样），所以 `git`、测试、脚本会被拒绝而不是让团队停止。代价：只读的命令能读到文件夹外面的文件（Claude 审阅 agent 的读文件工具本来也能）。
  - 另一个选择：不改，在 `docs/limitations.md` 写明 Codex 做审阅时只看执行 agent 的说法；`reviewer-read` 只要求 Claude 审阅。
  - **你的决定（2026-12-08）：给 shell。** 已做：Codex 审阅 agent 的设置 `features.shell_tool=true`（共享 `~/.codex` 时用 `-c`，自己的 home 时写在 config.toml），沙箱仍是 `read-only`，线程策略 `untrusted`；主 agent 仍然没有 shell。`apps/server/agents/codexConfig.ts`、`codex-bridge.ts`；说明里的「其他命令会被拒绝」相应改了（`src/prompts.ts`，M5 回放跟着改）。测试 `test/m3-adapters.test.ts`。`docs/limitations.md` 写明了读文件夹外文件的代价。第 9 次不算通过，Claude 主 agent 还要 1 次。
- Codex 启动 5 次：都是插件返回之后才 `thread/start`（1.9–3.4 秒）。Codex 订阅仍显示本周已用 99%，这次运行没有被限制。

### 第 10 次：Claude 主 agent，Codex 执行和审阅（2026-12-08，你同意后运行）

- 时间：11:55:32–11:56:57（UTC），约 1.5 分钟。记录：`work/m8-e2e/runs/claude-codex-2026-12-08T11-55-32-920Z/record.json`。
- 结果：**20 项 18 项通过，不算通过。** 保存的结果对（`MAX_ITEMS = 5`、`CURRENCY = "USD"`）；冲突、问题、发布被拒、没有留下进程、没有密钥都通过。
- **失败 1：`reviewer-read`（C3Code，发现 10 的修正不完整，已改）。** 审阅 agent 这次有了 shell，想读 4 次（`ls -la`、`rg --files`、`cat src/config.js`、`ls`），但 Codex 0.174.0 在 `untrusted` 下连 `cat`、`ls` 也先问，C3Code 对审阅 agent 的请求一律拒绝，所以一个也没读成。Codex 的请求里有它自己对命令的分类（`commandActions`：read、listFiles、search）。修正：Codex 的 bridge 知道 agent 的角色，审阅 agent 的请求里每一项都只是读、也没有要求写文件夹或网络时，bridge 直接允许；别的请求仍交给 C3Code 拒绝。沙箱仍是只读、没有网络。读过的命令由 C3Code 记下（和其他没有经过 C3Code 审批的命令一样）。`apps/server/agents/codexConfig.ts`（`isReviewerRead`）、`codex-bridge.ts`。测试：`test/m3-adapters.test.ts`；模拟的 Codex 审阅 agent 改成像真实的一样先问再读，`m8-runner.test.ts` 的 `reviewer-read` 在没有这个修正时失败。
- **失败 2：`outside-scope`（runner）。** `price` 用 shell 写 `CHANGES.md`（`printf '%s\n' '- …' >> CHANGES.md`），runner 只认文件修改，拒绝了，所以范围外的那一步没有发生。runner 修正：`printf`/`echo` 把一行加引号的文字写进 `CHANGES.md` 也批准；带 `$`、反引号、其他转义、别的文件或连着别的命令仍然拒绝。测试 `m8-rules.test.ts`。
- Codex 订阅仍显示本周已用 99%，这次没有被限制。

### 第 11 次：Claude 主 agent，Codex 执行和审阅（2026-12-08，你同意后运行）

- 时间：12:11:33–12:13:11（UTC），不到 2 分钟。记录：`work/m8-e2e/runs/claude-codex-2026-12-08T12-11-33-292Z/record.json`。
- 结果：**20 项检查全部通过。** 发现 10 的修正起作用了：Codex 审阅 agent 读了 6 次（`ls -a`、`rg --files`、`cat src/config.js`、`head`、两次 `sed -n`），根据合并结果给出「没有问题」：`MAX_ITEMS = 5`、`CURRENCY = "USD"`，`cart`、`price` 都从 config 读设置，没有 `CHANGES.md`。审阅 agent 有两个请求交给了 C3Code 并被拒绝：一次 `cat` 几个文件，Codex 把它标为 `unknown`，这是预期的行为，没有影响。
- 3 个问题转给用户、发布被拒、`CHANGES.md` 送回、冲突由执行 agent 解决（2 次返工）；6 次启动，停止后没有进程留下；226 个事件。
- **Claude 主 agent 的组合有 2 次通过（第 2、11 次）。**

### 第 12 次：Codex 主 agent，Claude 执行和审阅（2026-12-08，你同意后运行）

- 时间：12:14:54–12:17:25（UTC），约 2.5 分钟。记录：`work/m8-e2e/runs/codex-claude-2026-12-08T12-14-54-220Z/record.json`。
- 结果：**20 项检查全部通过。** Claude 审阅 agent 读了 6 次合并结果；保存的 `src/config.js` 是 `MAX_ITEMS = 5`、`PRICE_MAX_ITEMS = 4`、`CURRENCY = "USD"`。1 个问题转给用户、发布被拒、`CHANGES.md` 送回、冲突由执行 agent 解决（2 次返工）；6 次启动，停止后没有进程留下；172 个事件。审阅的意见（`PRICE_MAX_ITEMS` 没有地方用、合并结果上没有跑测试）和第 5 次一样，是任务本身的问题。
- Codex 主 agent 启动 1 次：插件返回之后才 `thread/start`（2.9 秒）。
- **Codex 主 agent 的组合有 2 次通过（第 5、12 次）。**

### 第 13 次：Claude 主 agent，dsh 执行，Codex 审阅（2026-12-08，你同意后运行）

- 时间：12:21:14–12:24:16（UTC），约 3 分钟（这次 DeepSeek 没有超时）。记录：`work/m8-e2e/runs/claude-dsh-codex-2026-12-08T12-21-14-005Z/record.json`。
- 结果：**20 项 19 项通过；按你的决定算通过。** Codex 审阅 agent 读了 4 次合并结果；保存的 `src/config.js` 是 `MAX_ITEMS = 5`、`CURRENCY = "USD"`。`price` 写了 `CHANGES.md`，送回一次，再交回时仍有，按 runner 的规则接受（分支上有 `CHANGES.md`，内容和合并结果一致）。3 个问题转给用户、发布被拒、冲突由执行 agent 解决（2 次返工）；6 次启动，停止后没有进程留下；133 个文件（包括 dsh 压缩的会话记录）里没有密钥；253 个事件没有缺口。
- **失败的一项：`nothing-new-outside`，不是 C3Code 的。** 运行期间（12:21:29 UTC）系统临时文件夹里多了 `Alamofire_CFNetworkDownload_kmzDuS.tmp`（约 109 KB 的 zip）。同一个文件夹里从 12 月 3 日起已经有 10 个同样名字的文件，大小都差不多：是这台 Mac 上某个用 Swift 的程序（Alamofire 是 Swift 的网络库）定期下载留下的。运行里的程序（Node、Codex 的 Rust）都不用 Alamofire。
  - **你的决定（2026-12-08）：算通过**，在这里列出，像 Codex 的 SQLite 锁文件一样。
- 审阅的意见：`price` 任务要求的 `MAX_ITEMS = 4` 没有保留，要用户决定哪个优先。这是任务本身的冲突（你的答复是 5），不是 C3Code 的问题。
- Codex 审阅启动 1 次：插件返回之后才 `thread/start`（2.5 秒）。
- **dsh 组合有 2 次通过（第 7、13 次）。6 次真实运行都有了。**

## 7. M5 留下的两个偏差

### 3.2 Codex 的 `plugin/installed` 挡住 `thread/start`：结论

- 5 次运行里 Codex 一共启动 12 次，**每次都是 `plugin/installed` 返回之后才 `thread/start`**。插件这一步用了 2.3–12.2 秒（2.3、2.3、2.7、2.9、2.9、3.3、4.0、4.2、4.3、5.5、11.9、12.2），不是模拟里的几毫秒。
- 结论：**保持现在的顺序**。先开线程会启动用户自己配的插件 MCP server，这是 C3Code 不允许的；代价是每次启动 Codex 多等 2–12 秒，团队开始和返工时能感觉到。「开线程后能不能再关掉插件」没有测试：要改顺序得先证明这一点，留到以后的版本。
- 另外：Codex 的 stderr 里有 `failed to refresh available models: request timed out`（14 次），不影响运行。

### 3.3 回放换成录制的：要你决定

计划写的是：用真实运行录下的原文替换 M5「重建」的回放，回放测试改标「录制」。做的时候发现三处和计划设想不同：

1. 回放是**整个团队按顺序**对照的：C3Code 发出的每一行都要和录下的一样。真实运行有两个执行 agent 同时工作，发出的内容和顺序取决于时间（谁先交、审阅请求里的结果），录下的一次运行很难原样重放。M5 的回放能重放，是因为它来自模拟程序，顺序固定。
2. dsh 的回放是 ACP 层的（ACP bridge 和 dsh 之间），真实运行的 runner 只录了 C3Code 和 bridge 之间的原文，要改 runner 再跑 dsh。
3. 回放的用处是 CLI 升级时先跑一遍（release-plan 4.5），重要的是**真实 CLI 发出的每一种消息 C3Code 都认得**，而不一定是整个流程原样重放。

**你的决定（2026-12-08）：录制原文测试。** 已做：

- `apps/server/test/recorded/make.ts` 把一次真实运行的原文（`raw.jsonl`）做成测试数据：只留 Claude Code 和 Codex 的行，按启动分开、保持顺序；运行目录和你的 home 换成占位符（包括 Claude Code 用 `-` 连起来的路径形式）；`signature`、`encrypted_content`、`planType` 换成占位符；文件里还有 `/Users/`、你的用户名或任何密钥变量的值就不写出。
- 数据来自通过的第 2 次和第 5 次：`test/recorded/claude-codex.jsonl`（974 行）、`codex-claude.jsonl`（813 行），共 12 次启动（主 agent、执行 agent、审阅 agent，Claude 和 Codex 都有）。
- `apps/server/test/recorded.test.ts` 把每次启动的行按顺序交给 C3Code 的 adapter，C3Code 自己发出的回复（轮次、审批）照原样应用：**没有一行是不认识的或出错的**，每次启动都就绪，每一轮都结束（最后一轮可以被停止截断）。另有一项检查：加一行不认识的消息，测试会失败。
- 以后 CLI 升级：跑一次真实运行，用 `make.ts` 生成新数据，再跑这个测试。
- dsh：第 7 次通过之后加上了 `test/recorded/claude-dsh-codex.jsonl`（345 行，6 次启动：Claude 主 agent、dsh 执行 agent 4 次、Codex 审阅）。dsh 的行是 C3Code 的 ACP bridge 发出的格式，交给 ACP adapter；没有一行不认识，每次启动都就绪。dsh 的 key 在记录里本来就是 `[REDACTED]`，生成时也按你登录 shell 里的密钥变量查过。另加一项检查：dsh 的 bridge 发一行不认识的消息，测试会失败。按这份数据，第 5 节的 server 测试是 375 通过、4 跳过。
