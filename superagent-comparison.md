# DeepSeek Super-agent 与 C3Code、Orca、T3 Code 的对比

> 日期：2026-12-02。
> 依据：[deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) 的 README 和 `docs/000`–`008`、`SETUP.md`（通过 raw.githubusercontent.com 读取，仓库只有 1 个提交，看不到日期）。只读了文档，没有读源码，也没有运行。文章《Exploring Super-agent Design: Towards a More Autonomous Agent System》本身没有找到原文链接，下面不引用文章里的说法。媒体报道里「一个人只能同时盯 3–5 个会话」的数字，在仓库文档里**没有找到**。
> Orca、T3 Code 的资料见 [mechanisms-orca-vs-t3.md](mechanisms-orca-vs-t3.md)，DeepSeek Harness 本身见 [deepseek-harness-comparison.md](deepseek-harness-comparison.md)。
> 标注：**[事实]** 来自仓库文档；**[判断]** 是我的分析。

---

## 1. 结论 [判断]

1. **目标和 C3Code 很接近**：都想让人少操心。Super-agent 的原则是「尽量少占用人的注意力，尽量多给价值」[事实]；C3Code 也只在批准计划和回答升级的问题时打扰用户。
2. **但它解决的是另一半问题**：Super-agent 是「从团队聊天和 GitHub 里接活，派给 worker 做完交 PR」的**接单和分派**系统；C3Code 现在做的是「多个不同 CLI 的 agent 在一个团队里协作，并且每一步都能被检查」的**协作和验证**底座。
3. **它的 worker 只能是 DeepSeek Harness 会话**，文档里没有提到 Claude Code 或 Codex [事实]。C3Code 的价值之一正是让 Claude Code 和 Codex 一起工作。
4. **它的安全边界很薄**：worker 以操作者的系统用户、`danger-full-access` 运行，没有沙箱；文档自己写明这些限制「不是安全边界」，要隔离就用单独的系统账号 [事实]。C3Code 走的是相反的方向：先什么都不给（现在连内置工具都没有），每次运行都检查。
5. **「可验证」仍然空着**：它没有独立的审阅 agent，完成与否靠 PR 被人合并、或 worker 交出的报告 [事实]。C3Code 有审阅者角色和每次运行的检查。
6. **最值得借鉴的是工程细节**：观察模式、结构化的单个问题、上下文预算、先存后做的效果队列、「诚实交付」规则。见第 4 节。

---

## 2. Super-agent 是怎么做的 [事实]

| 方面 | 做法 | 文档 |
| --- | --- | --- |
| 形态 | 面向一个 GitHub 仓库的主动式编程 agent，打包成 DeepSeek Harness 的 bundle；研究原型，不是正式产品 | README |
| 接活 | 监听 GitHub，可选飞书；GitHub 默认每分钟轮询一次，飞书另有事件通道；对话最后一次触发后继续关注两周 | 003、006 |
| 谁能派活 | 主机执行允许名单、规则和授权（Mandate）；消息、评论、引用的文档只是输入，不能改变权限。接收模式 `off`、`observe`（默认，只记录「本来会接受」）、`auto` | 002、003 |
| router | 主会话。评估触发、接受并分派工单（Ticket）、回复；按提示词规定「只路由，不做技术决定」。它仍然有 bash 和读文件工具，靠提示词而不是工具限制让它不写代码 | 001、004、007 |
| worker | 每个工单一个执行会话和一个目录（`worker-<工单 id>`）；准备命令「通常用 git worktree」，但不强制；数量由 `executor.maxWorkers` 设置 | 003、006、007 |
| 权限 | worker 以操作者的系统用户、`danger-full-access` 运行，不需要审批；能按路径执行程序、读操作者的 home；没有容器或沙箱 | 003、006 |
| 凭据 | 单独的 GitHub agent 账号（不能用 GitHub App）；`gh` 包装器；去掉名字里含 KEY、PASSWORD、SECRET、TOKEN 的环境变量；单独的 git 配置；飞书机器人用单独配置 | 006 |
| 等待 | router 不能等待：拒绝 sleep、超过 30 秒的 shell 和超过 5 秒的任务等待；worker 的报告和问题被「插入」router 的下一轮；worker 的命令 5 秒后转后台，好让新消息在下一步到达 | 003、004、007 |
| 状态 | 一个 SQLite 文件（trigger、ticket、decision、effect、outbox 等表），有版本和迁移；效果「先存后做」，带重试和退避；**旧记录不会删除，会一直增长** | 006、007 |
| 问人 | 一次只问一个具体问题，放在结构化的 `human_action` 字段里原样转给人 | 000、004 |
| 上下文 | 有硬上限：触发文本 4,000 字符；对话窗口只取开头 5 条和触发前后 5 条，普通消息截到 400 字符；worker 报告摘要 600 字符并附读取指针；路由备注不超过 30 个词 | 004、007 |
| 完成 | 工单以报告结束，或以它开的 PR 都关闭为准；默认由人合并；默认自动合并规则：只限本工单开的 PR、已就绪、审批覆盖最新提交、改动少于 200 行。规则写明「开 PR 不等于完成，草稿要标未完成」 | 003、004 |
| 重启 | 正在运行的任务记为「host restarted」，新任务带一条恢复说明；worker 会话在重启后保留 | 003 |

---

## 3. 四家对比

| 方面 | C3Code（现在） | Super-agent | T3 Code | Orca |
| --- | --- | --- | --- | --- |
| 定位 | 多个 CLI agent 的协作和验证 | 从聊天和 GitHub 接单、派活、交 PR | 统一界面驱动各家 agent | 管理 worktree 和终端 agent |
| agent 来源 | Claude Code（Agent SDK）、Codex（app-server） | 只有 DeepSeek Harness 会话 | Claude、Codex、ACP 等十几种 | 各种 CLI，以终端为主 |
| 协调者 | lead 只有 5 个 C3Code 工具，**用工具集限制**，不能直接动代码 | router 有 bash，**靠提示词**不写代码 | 父线程用 `delegate_task` | coordinator 用 `orca orchestration` |
| 人的位置 | 批准计划；回答 lead 升级的问题 | 允许名单派活；一次一个结构化问题；人合并 PR | 审批卡片 | TUI 审批、决策门 |
| worker 权限 | 目前只有角色工具，不能改文件 | 完全访问，没有沙箱 | Provider 原生的权限模式 | agent 自己的权限设置 |
| 等待方式 | 只在有消息时开一轮；轮次外的工具调用被拒绝并记录 | router 禁止等待；报告插入下一轮；外部来源轮询 | 子任务完成时唤醒父线程 | 事件唤醒，禁止轮询 |
| 状态 | SQLite 事件和回执（`requestId` 防重复执行） | SQLite 表和效果队列，无清理 | 事件溯源和投影 | daemon 托管 PTY |
| 审阅和验证 | 审阅者角色；每次运行检查进程、工具、凭据、轮次、用量 | 没有审阅 agent；靠人合并和诚实交付规则 | 没有独立验证 | 没有独立验证 |
| 隔离 | 独立进程组；只给必要的环境变量；关掉用户的插件、MCP 和设置 | 建议单独的系统账号；每工单一个目录 | Provider 实例隔离凭据 | 每个账号独立 home |

---

## 4. 对 C3Code 的影响 [判断]

### 4.1 值得借鉴

1. **观察模式**：自动化程度先「只记录本来会做什么」，看过记录再打开。C3Code 以后让 lead 自动批准小任务、或让 agent 主动接活时，可以先有 observe 档。
2. **结构化的单个问题**：问题放在固定字段里原样转给人，一次一个。C3Code 的 `ask_user` 已经是单个问题，可以再加「需要人做什么」的类型（决定、提供信息、审阅）。
3. **上下文预算**：每段转给 agent 的文字都有上限，长内容用摘要加读取指针。C3Code 现在的轮次文字和结果摘要只有 4,000 字符的上限，没有分级截断，任务多了会膨胀。
4. **先存后做的效果队列**：所有对外动作先写库再执行，带重试；重启时把进行中的任务标成「host restarted」并给新任务一条恢复说明。C3Code 的消息已经先存后送，但重启恢复还没做，这正好是参考。
5. **诚实交付规则**：「开 PR 不等于完成」「草稿标未完成」「失败就报失败」。可以写进 worker 和审阅者的说明，并作为审阅者的检查项。
6. **router 不许等待的硬限制**：它在工具层面拒绝 sleep 和长时间等待。C3Code 现在只靠「轮次外拒绝调用」；以后 agent 有了 shell，也需要类似的限制。
7. **凭据清理的思路**：按名字去掉 KEY、PASSWORD、SECRET、TOKEN。C3Code 用的是更严的白名单。刚加的代理变量如果地址里带账号密码，是白名单里唯一可能带密码的值，报告已经会标出来。
   > **2026-12-03 更新**：这条已经过时。M1 改为像 Orca 一样传入登录 shell 的全部变量，v0.1 也决定这样做，不按名字过滤（[v0.1-plan.md](v0.1-plan.md) 决定 1）。

### 4.2 不建议照搬

1. **worker 完全访问、没有沙箱**：和 C3Code 的「可验证」定位相反。C3Code 给 agent 开放 shell 和编辑时，应该配 worktree 加进程和文件检查，而不是直接 full access。
2. **协调者靠提示词约束**：R2 里我们的 lead 只有 C3Code 的工具，从工具层面就动不了代码，这比提示词可靠。
3. **记录无限增长**：C3Code 需要保留策略。

### 4.3 差距

- C3Code 的 agent 目前还不能写代码（没有内置工具），Super-agent、T3、Orca 都能。下一步给 worker 开放受控的编辑和 shell，是三家对比里最大的缺口。
- 没有接单入口（GitHub、聊天），没有 PR 交付，没有重启恢复。
- 好在「多个 CLI 一起工作」和「每次运行都能检查」这两点，四家里只有 C3Code 在做。

---

## 资料来源

- [dsh-superagent-prototype 仓库](https://github.com/deepseek-ai/dsh-superagent-prototype)：README，`docs/000-philosophy.md`、`001-domain.md`、`002-authorization.md`、`003-execution.md`、`004-prompts.md`、`005-panel.md`、`006-deployment.md`、`007-architecture.md`、`008-cookbook.md`，`SETUP.md`
- 媒体报道（只用来找原始资料）：[Help Net Security](https://www.helpnetsecurity.com/2026/11/02/deepseek-dsh-superagent/)、[SCMP](https://www.scmp.com/tech/article/3372884/deepseek-unveils-ai-super-agent-coding-race-openai-anthropic)
