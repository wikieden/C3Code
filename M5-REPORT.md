# M5 server 核心：报告

> 日期：2026-12-06。对应 [M5-PLAN.md](M5-PLAN.md) 和 [v0.1-plan.md](v0.1-plan.md) 第 6 节。
> **M5 没有运行任何模型，没有花钱。** 所有 agent 都是模拟的：真实的 bridge 加模拟的 CLI，或者回放。
> 分支 `m5-plan`，只在本机，没有推送，没有开 PR。

## 结论

第 5 节的 9 条通过条件里，**8 条在本机通过**。第 8 条（检查）只完成了本机部分：Node 26 和 Node 24 都在本机完整跑过；**CI 没有跑**，因为 GitHub Actions 还因为账单不启动。按计划第 7 节，CI 跑通之前第 8 条不算通过，由你决定。

另外有两处和计划不一样（第 3 节），请你看一下。

## 1. 通过条件逐条

| # | 条件 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 从计划到审阅，三种组合，模拟和回放各一次 | 通过 | `e2e.test.ts`（模拟）、`replay.test.ts`（回放） |
| 2 | 测试搬迁对照表完整，搬来的测试通过 | 通过 | [PORTING.md](apps/server/test/PORTING.md)：15 个文件搬来，13 个 `r0/` runner 的测试留给 M8 并写明原因 |
| 3 | 本机安全 | 通过 | `security.test.ts`：从 server 自己的路由表列出全部路由 |
| 4 | 严格解码 | 通过 | `contracts.test.ts`、`store.test.ts` |
| 5 | 能力 | 通过 | `capabilities.test.ts`、`m4.test.ts` |
| 6 | Codex 的 401 和启动等待 | 通过，有一处偏差 | `e2e.test.ts`、`access.test.ts`、`codex.test.ts`；偏差见 3.2 |
| 7 | 崩溃 | 通过 | `crash.test.ts`：五种 outbox 意图 |
| 8 | 7 项检查 | **本机通过，CI 没跑** | 见第 2 节 |
| 9 | 没有运行模型 | 通过 | 只用模拟 CLI 和回放 |

### 1.1 从计划到审阅（条件 1）

客户端只用 WebSocket RPC（`Command`、`GetTeam`、`WatchTeam`），不经过界面。三种组合：Claude 主导、Codex 执行、Claude 审阅；Codex 主导、Claude 执行、Codex 审阅；Claude 主导、dsh 执行、Codex 审阅。

- **模拟 agent**（`e2e.test.ts`）：真实的 Claude、Codex bridge 和真实的 ACP bridge，后面是模拟的 CLI。两个任务：一个命令批准，一个命令拒绝并带说明；两个改文件请求都在等的时候停止，两个请求作废，之后再批准被拒绝；继续后全部批准，直到审阅。另外检查：拒绝说明保存了；`WatchTeam` 收到的事件序号连续、没有缺；最后再停一次，每个 Codex 启动的 bridge 报告里都没有错误。
- **回放**（`replay.test.ts`）：一个任务的场景（`test/replays/scenario.ts`）：计划 → 确认 → 请求发布 → 拒绝并带说明 → 请求写文件 → 停止 → 继续 → 全部批准 → 结果 → 审阅。每个 agent 的每次启动有一个回放文件（共 15 个，在 `apps/server/test/replays/`）。
  - Claude 和 Codex 的回放代替整个 bridge，C3Code 的真实适配器读它；dsh 的回放代替 ACP agent，前面是真实的 ACP bridge，所以 dsh 的启动检查照常生效。
  - 回放程序（`src/replay/player.ts`）按顺序发 agent 的消息、调用 C3Code 的 MCP 工具，等 C3Code 发来下一行再继续；**C3Code 发的和记录的不一样时立即停下**，报告第一处不同。测试里故意改了三处（计划版本、Claude 的批准结果、dsh 的提示词），三种组合都立即失败，并指出不同的位置。
  - 选 A：回放文件标明 `"label": "rebuilt, not recorded"`。它们是从模拟运行的原文表（和 dsh 的 ACP 线路）生成的，不是真实 CLI 录的（`test/replays/record.test.ts`，设 `C3_RECORD_REPLAYS=1` 才运行）。会变的值换成占位符：ID、agent 目录、MCP 地址；凭据在保存时已经去掉。生成时检查文件里没有本机路径和凭据，有就不写。
  - 只用一个任务，是为了不让两个执行 agent 同时给主导 agent 发结果，否则每次的顺序可能不同，回放会失败。两个任务、同时进行的情况由模拟 agent 那一半覆盖。
  - 连续跑了 5 次，都通过。重新生成一次，只有模拟 CLI 自己的随机线程 ID 不同，另有一处 MCP 调用和相邻的一行 agent 消息换了位置（两种顺序都正确）。

### 1.2 本机安全（条件 3）

- 只监听 `127.0.0.1`。启动凭据随机生成，写进 `0600` 的文件，只能用一次，5 分钟后失效；`POST /auth/session` 用它换会话，设置 `HttpOnly; SameSite=Strict` 的 cookie。没有 `Origin` 的客户端（非浏览器）在响应里拿到会话凭据，用 `Authorization` 头。
- 一个全局中间件在路由之前检查所有请求，包括 WebSocket 升级和不存在的路径：`Host` 只能是 `127.0.0.1:<端口>` 或 `localhost:<端口>`；有 `Origin` 时必须同源；`/mcp` 只认 agent 的凭据，其他路径只认用户会话。
- 测试从 server 自己的路由表列出全部路由，逐个发未认证、`Host` 不对、`Origin` 不对的请求，新加的路由不用改测试。
- 数据目录不是 `0700` 时拒绝启动；数据库和凭据文件 `0600`。
- 日志、数据库、临时文件里找不到测试放进去的凭据（`additions.test.ts`、`store.test.ts`）。

### 1.3 严格解码（条件 4）

- 遍历全部 RPC 和 MCP 工具，确认都是严格解码。**发现并修好一个问题**：没有字段的 RPC（`Schema.Struct({})`）即使设了 `onExcessProperty: "error"` 也接受多余字段，改成 `NoFields`（加 `isMaxProperties(0)`）。
- 不认识的事件、投影和事件对不上的团队不加载；比自己新的数据库拒绝启动（`store.test.ts`）。
- agent 的原始消息先脱敏、记录位置、按原文保存，再解码；不认识的字段保留（`store.test.ts`）。

### 1.4 能力（条件 5）

- 两个名字随便起的 provider（`LEADER`、`HELPER`）通过 `decide` 跑完流程；按声明拒绝不支持的角色。
- 扫描 `domain.ts`、`TeamStore.ts` 和 `store/`，不能出现 provider 的名字（扫描找到过 `TeamStore.ts` 注释里的一个 "Codex"，已改）。
- dsh 只能做执行 agent；版本不对、没有加载插件、插件没报告已加载时不启动。**发现并补上一个漏洞**：原来只检查参数，换一个程序用同样的参数也能通过；现在还检查 bridge 必须用运行 C3Code 的同一个 Node。

### 1.5 Codex（条件 6）

- **停止时的 401**：原因找到了，不只是凭据收回得早：MCP server 没有打开 `allowSessionTermination`，`DELETE` 一直返回 405。现在：关闭 bridge 输入 → Codex 删除 MCP 会话（这时 launch 正在关闭，`DELETE` 仍然认它的凭据）→ 等 bridge 退出（Codex 最多 5 秒）→ 收回凭据。之后再用这个凭据会被拒绝（`access.test.ts`）。
  - 检查方法：模拟的 Codex 在关闭时真的发 `DELETE`，结果不是 200/204 就写一条和真实 Codex 一样的 `DELETE returned HTTP …` 错误；测试在每个 Codex 启动停止后读 bridge 报告，必须没有错误。改回原来的做法时这项测试会失败（先看到 401，后看到 405）。
- **启动等待**：`account/read` 放到后台，和 `thread/start` 同时进行；**就绪仍要等它的结果**。测试用一个慢 2 秒的账户请求，确认 `thread/start` 在账户结果之前开始、就绪在账户结果之后；账户请求出错时永远不就绪。`plugin/installed` 见 3.2。

### 1.6 崩溃（条件 7）

五种 outbox 意图（启动、发送一轮、回复审批、停止、检查范围）各在「已开始」之后杀掉 server。重启后：意图是「无法确认」，没有重做，团队停下等用户。

## 2. 检查（条件 8）

| 检查 | Node 26.13.1 | Node 24.22.3 |
| --- | --- | --- |
| 版本、两种类型检查、lint、格式、测试、构建 | 全部通过 | 全部通过 |
| CI（macOS，两个版本） | **没有跑**：GitHub Actions 因为账单不启动 | 同左 |

数字见第 5 节。

## 3. 和计划不一样的地方

### 3.1 目录结构

计划第 2 节的 `domain/`、`outbox/`、`approvals/`、`supervisor/` 没有分出来：规则还在 `src/domain.ts`，outbox 执行、审批回复和适配器还在 `src/Supervisor.ts`（原型的结构）。新加的部分按计划放了：`store/`、`security/`、`transport/`、`replay/`。
行为和测试不受影响；条件 5 的「编排层没有 provider 名字」扫描的是 `domain.ts`、`TeamStore.ts`、`store/`。建议 M6 动 Git 层时一起拆，那时 Supervisor 也要改。

### 3.2 `plugin/installed` 仍然挡住 `thread/start`

计划写的是 `account/read` 和 `plugin/installed` 都放到后台。只做了 `account/read`；`plugin/installed` 现在和 `config/read` 同时进行，但 `thread/start` 仍要等它。原因：先开线程会启动用户自己配的插件 MCP server，原型就是为了避免这个才先查插件。这一步只多等一次本机请求（模拟里几毫秒）。如果你要按计划改，需要先确认真实 Codex 在开线程后能不能再关掉插件，这要真实运行。

### 3.3 回放的来源

计划第 8 节选 A 写的是「按 CLI 的接口文件和模拟程序重建」。实际做法是让模拟程序跑一遍，从原文表和 ACP 线路生成回放，这样回放里的每一行都是真实 bridge 发出或收到过的。标签照计划写「rebuilt, not recorded」。M8 的真实运行会自动录下原文，可以用同一个生成程序替换。

## 4. 其他

- 回放程序只在测试里用，server 本身不认识回放；provider 配置里写回放程序的命令就能用。
- 原型 `work/m1-collab/project` 没有改动。

## 5. 数字

两个版本都跑在提交 2a3cbd1 上（Node 24 用 `ci/select-node.mjs 24.22.3` 在一份副本里跑，`C3_EXPECT_NODE=v24.22.3`）：

| | Node 26.13.1 | Node 24.22.3 |
| --- | --- | --- |
| `packages/contracts` | 9 通过 | 9 通过 |
| `apps/server` | 240 通过，4 跳过 | 240 通过，4 跳过 |
| 7 项检查 | 全部通过 | 全部通过 |

跳过的 4 个：3 个是生成回放的测试（只在 `C3_RECORD_REPLAYS=1` 时运行）；1 个只在关掉 SIP 的 Mac 上运行（原型就有）。

## 6. 你的决定（2026-12-06）

**接受三处不一样的地方，开 PR。**

1. 3.1 目录结构：接受。`domain/`、`outbox/`、`approvals/`、`supervisor/` 在 M6 动 Supervisor 时一起拆。
2. 3.2 `plugin/installed` 仍在 `thread/start` 之前：接受。真实 Codex 开线程后能不能再关掉插件，在 M8 的真实运行里查。
3. 3.3 回放的来源：接受。标签仍是「rebuilt, not recorded」，M8 的真实运行录下原文后用同一个生成程序替换。
4. 第 8 条（CI）：按本机通过接受，和 PR #10 一样；GitHub Actions 的账单问题解决后再跑 CI。合并前在本机用 Node 26.13.1 重跑了完整检查：contracts 9 通过，server 240 通过、4 跳过，构建通过。

