# 原型测试搬迁对照表（M5）

原型在 `work/m1-collab/project/test/`（28 个文件）。M5 的规则（[M5-PLAN.md](../../../M5-PLAN.md) 第 3 节）：每个文件要么搬过来并通过，要么写明不搬的原因。没有对应、也没有原因的，算不通过。

## 搬过来的（15 个）

原文件名不变，放在 `apps/server/test/`。改动只有：导入改成 `@c3code/contracts`；`decide` 多一个参数（能力）；事件带 `seq`；用户凭据改成「启动凭据换会话」；数据放进 `0700` 的数据目录。

| 原型文件 | M5 文件 | 改了什么 |
| --- | --- | --- |
| access.test.ts | access.test.ts | Origin 规则改成「没有或同源」（MCP 仍拒绝所有 Origin）；新增：停止时能关闭 MCP 会话、结束后不能（通过条件 6） |
| adapters.test.ts | adapters.test.ts | 无 |
| additions.test.ts | additions.test.ts | 查找泄露凭据时多查启动凭据和会话；文件名改成数据目录里的 |
| domain.test.ts | domain.test.ts | `decide` 传入能力 |
| flow.test.ts | flow.test.ts | 无 |
| m3-adapters.test.ts | m3-adapters.test.ts | 无 |
| m3-domain.test.ts | m3-domain.test.ts | `AgentRequested` 带能力 |
| m3-outside.test.ts | m3-outside.test.ts | 无 |
| m3.test.ts | m3.test.ts | 无 |
| m4.test.ts | m4.test.ts | worker 改用模拟的 dsh 安装（`fakeDsh.ts`），这样能通过 dsh 启动检查；新增 5 个：版本不对、没有询问插件、bridge 不等插件、换了运行程序、插件没报告加载（通过条件 5） |
| processes.test.ts | processes.test.ts | 无 |
| proxy.test.ts | proxy.test.ts | 无 |
| receipts.test.ts | receipts.test.ts | 存储传入能力 |
| restart.test.ts | restart.test.ts | C1 改成「每次启动换启动凭据，旧会话失效」 |
| shellEnv.test.ts | shellEnv.test.ts | 无 |

## 不搬的（13 个）：都是 `r0/` 真实运行 runner 的测试，留给 M8

这些文件测的是原型 `r0/` 目录里的真实运行程序（R0–R3、T1、T2 和 ACP 的 R0–R2）：它怎样启动一次真实运行、给 agent 什么目标、自动回答什么、跑完以后做哪些检查。M5 不搬 `r0/`（M5-PLAN 第 1、3 节），M8 重写真实运行时一起搬。

| 原型文件 | 测的是 | 产品代码在 M5 里由谁覆盖 |
| --- | --- | --- |
| acp-programs.test.ts | `r0/acp.ts` 检查 ACP 启动的程序、dsh 自带的 ripgrep | — |
| acp-r0.test.ts | ACP 的 R0 runner | m4.test.ts（真实 ACP bridge + 模拟 ACP agent） |
| acp-r1.test.ts | ACP 的 R1 runner（T1 + ACP worker） | m4.test.ts、e2e.test.ts（dsh 组合） |
| acp-r2.test.ts | ACP 的 R2 runner（T2 + ACP worker） | e2e.test.ts（Claude 主导、dsh 执行、Codex 审阅） |
| auto-answers.test.ts | `r0/autoAnswers.ts` 真实运行的自动回答 | —（runner 的策略，不是产品规则） |
| codex-probe.test.ts | `r0/codexProbe.ts` 的 `--check-only` | — |
| r0.test.ts | R0 runner 和它的 77 项检查 | codex.test.ts、e2e.test.ts（真实 bridge + 模拟 CLI） |
| r2.test.ts | R2 runner | e2e.test.ts |
| r3.test.ts | R3 runner（停止、重启） | crash.test.ts、restart.test.ts、e2e.test.ts（停止 → 继续） |
| record-end.test.ts | `r0/shared.ts` 没有报告时留下记录 | — |
| requests.test.ts | `r0/requests.ts` 给审批请求起名、找重复 | — |
| t1.test.ts | T1 runner | m3.test.ts、e2e.test.ts |
| t2.test.ts | T2 runner | e2e.test.ts（同样的两个任务和 `fake-t2` 模式） |

## M5 新增的测试

| 文件 | 通过条件 |
| --- | --- |
| ../../../packages/contracts/test/contracts.test.ts | 4（严格解码、未知事件、JSON Schema） |
| security.test.ts | 3（按路由表列出所有路由；启动凭据；文件权限；脱敏） |
| store.test.ts | 解码规则 2、3、5 |
| capabilities.test.ts | 5（名字随便起的 provider；按声明拒绝角色；规则里没有 provider 名字） |
| codex.test.ts | 6（`account/read` 不挡 `thread/start`，但之前不算就绪） |
| crash.test.ts | 7（五种 outbox 意图） |
| e2e.test.ts | 1（模拟 agent 的一半）、6（停止时没有 401） |
| replay.test.ts | 1（回放的一半） |
