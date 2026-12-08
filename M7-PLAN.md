# M7 Web 界面：计划和通过条件

> 日期：2026-12-06。状态：**已批准（2026-12-06）**：计划、第 5 节的通过条件和「M6 前 / 等 M6」的划分；第 8 节第 2–9 项都选 A。对应 [v0.1-plan.md](v0.1-plan.md) 第 8 节。
> 和 M3–M5 一样，**先写通过条件再写代码**。M7 **不运行任何模型**，不花钱：界面先用模拟数据，再接 M5 的 server，server 里只用模拟 agent 和 M5 的回放。
> 依据：[v0.1-plan.md](v0.1-plan.md) 第 1 节（并行）、第 7 节（M6）、第 8 节、第 10 节；[ui-design.md](ui-design.md) 第 2 节、4.2、4.3、4.3.1、第 5 节、第 8 节（原型检查过和没检查的），以及 6.2 里和界面有关的条目；[ui-prototype.html](ui-prototype.html)；`main` 上的 M5 代码（e54a8e1）：`packages/contracts`（`C3Rpcs`、`TeamView`、`Capabilities`、`ProviderInfo`），`apps/server/src/transport/user.ts`（`Command`、`GetTeam`、`WatchTeam`、`ListTeams`、`ListProviders`），`apps/server/src/security/Security.ts`（启动凭据、会话 cookie、`Host` 和 `Origin` 检查），各适配器的能力声明；[release-plan.md](release-plan.md) 2.1、4.2、4.4、4.5；M0 的网页（`work/m0-spike/project/apps/web`）；[M5 计划](M5-PLAN.md) 和 [M5 报告](M5-REPORT.md)。
> **写这份计划时没有改代码、没有安装包，也没有启动 agent。** M6（Git 层）在另一个会话里同时计划，这份计划不改 `v0.1-plan.md`。

## 0. 要回答的问题

1. 只看 M5 的契约和能力声明，界面能不能把 [ui-design.md](ui-design.md) 第 2、5 节做出来？缺什么要 server 补？
2. 只用键盘、用中文输入法、用屏幕阅读器，能不能走完核心流程？新事项会不会打断输入？
3. 界面上的说法是不是和真实状态一致：不写「已验证」「已确认全部退出」，`cooperative`、dsh 的沙箱和数据去向、恢复不可用都在开始前说清楚？
4. 浏览器在 M5 的本机安全规则下（一次性启动凭据、`Host`、`Origin`、全部认证）怎样打开界面，不放松这些规则？
5. 哪些检查在 M6 之前就能通过，哪些要等 M6 的真实改动和冲突？

## 1. 范围

| 在 M7 里做 | 不在 M7 里做 |
| --- | --- |
| `apps/web`：[ui-design.md](ui-design.md) 第 2 节的全部区域：左侧任务列表、对话、确认计划、待处理事项（一次一项）、团队条、排队和立即发送、决定记录、右侧面板（团队消息、单个 agent、冲突对比、合并后的改动）、项目和 agent 是否可用 | 桌面 App、手机访问、远程访问（v0.3 以后） |
| 每个 agent 的 `gate_strength` 和能力；不支持的功能显示为不可用并说明原因 | 复杂设置页、行内评论、checkpoint（v0.2） |
| 开始前的说明（第 2.5 节）；停止和恢复的文字按 4.3.1 如实写 | Antigravity 的条款说明（v0.5 接入时恢复） |
| 先用模拟数据（和 M5 契约同一形状），再接真实 server（模拟 agent、回放） | 真实 CLI 的运行（M8） |
| server 的补充：让浏览器打开界面、事件时间、界面缺的几个用户命令、开始前说明的声明（第 3 节） | Git 的规则本身：worktree、范围检查、合并、冲突、保存分支（M6）。M7 只显示 M6 给出的结果、发出用户的确认 |
| 键盘、中文输入法、屏幕阅读器、浅色和深色、三种窗口尺寸的测试 | Windows、Linux 的浏览器测试；Firefox 不承诺（决定 8） |
| macOS，Node 26 开发，阶段结束时 Node 24 完整跑一次 | 长对话的虚拟列表（只测量，见 5 第 12 条） |

原型 `ui-prototype.html` 不删、不改，留作对照；M7 的界面以它为准，样式的颜色变量从它搬过来。

## 2. 目录和组成

```
apps/web/
  index.html
  vite.config.ts          只监听 127.0.0.1；模拟模式用 Vite 开发服务器
  src/
    main.tsx
    app/          布局、任务切换（URL 的 hash，不加路由包）
    data/         RPC 客户端（AtomRpc，M0 的做法）、断线重连、模拟传输
    model/        纯函数：从 TeamView 和事件得到界面要的状态（待处理队列、团队条、决定记录、开始前说明、不可用的功能）
    text/         所有界面文字（zh-CN）和 provider 的显示名；禁用词检查读这里
    components/   对话、计划卡、待处理事项、团队条、输入框、队列、右侧面板、说明、确认框
    a11y/         live region、焦点管理、输入法判断
    styles/       tokens.css（原型的颜色变量，浅色和深色）、base.css
  fixtures/       模拟数据：每个场景一组 TeamSnapshot、EventEntry、ProviderInfo
  test/           Vitest：model、text、a11y 的纯函数
  e2e/            Playwright：模拟模式和真实 server 模式
```

### 2.1 数据层

- **只通过 M5 的 RPC**：`ListTeams`、`ListProviders`、`GetTeam`、`WatchTeam`、`Command`。不用 `/user/command` 和 `/user/teams/:id`（那是给非浏览器客户端的）。客户端用 contracts 里的 `C3Rpcs`，所以界面和 server 的类型是同一份。
- **怎样保持最新**：打开任务时 `GetTeam` 取快照和 `seq`，然后 `WatchTeam` 从这个 `seq` 订阅。收到事件后重新取一次快照（合并同一时刻的多个事件），事件本身用来更新决定记录、提醒屏幕阅读器。不在浏览器里复制 server 的 `evolve`，避免两份规则走样。快照不带原始工具输出（3.2 的线上数据预算），数据量小。
- **断线重连**（M0 报告 4.2.2 的遗留问题）：从最后的 `seq` 重新订阅，并重新取 `ListProviders` 这类只取一次的数据。重连期间界面显示「正在重新连接」，不清空已经显示的内容；输入框的内容和排队的草稿不丢。
- **会话失效**（server 重启后会话都没了）：WebSocket 被拒绝（401）时不反复重试，显示「需要重新打开：运行 `pnpm c3code open`」。
- **模拟传输**：在浏览器里用同一个 `C3Rpcs` 接口返回 `fixtures/` 的数据（用 Effect RPC 的测试客户端，或者实现同一接口的内存版本），所以界面代码不区分模拟和真实。**每份模拟数据在测试里用 contracts 的 schema 严格解码**，契约变了模拟数据就过不了测试。模拟模式只在开发构建里有；生产构建里不能有模拟数据和「原型场景」选择框（构建产物检查）。
- agent 发来的内容（`MessageView.body` 是 `Unknown`、问题、审批的命令和原因）一律按文字显示，不解释成 HTML；不用 `dangerouslySetInnerHTML`（lint 规则），测试里放入 `<img onerror>` 这类内容，确认原样显示（原型检查过的「特殊字符不会变成页面代码」）。

### 2.2 界面状态（`model/`）

纯函数，输入是 `TeamView`、事件列表（带时间，见 3.2）、`ProviderInfo`，输出界面要显示的东西。都有 Vitest 测试。

- **待处理队列**：审批（`approvals` 里 `pending`）、给用户的问题（`questions` 里 `status: "user"`）、无法确认的 agent（`process: "unknown"`、`paused`）、团队故障，以及 M6 之后的冲突、超出范围、没有审批的改动。按收到的顺序；**进程状态无法确认的排最前**（ui-design 第 5 节）。一次显示一项，标明「第 n 项，共 m 项」和来自哪个 agent。
- **团队条**：每个 agent 的状态（4.2 的 10 种，用文字加图标，不只靠颜色）和一句进展（只来自 agent 的真实消息或事件，`detail` 字段）；超过一段时间没有更新时显示最后更新时间，不判断为卡住。需要处理的 agent 排前面。展开规则照原型：宽且高的窗口里，有 agent 工作或有事项时默认展开。
- **状态到文字**：`ProcessStatus` 和 `TeamView.status` 映射到 4.2 的名字。`stopped`、`interrupted` 显示「已停止」「已中断」，并在说明里写 4.3.1 的原文：「没有找到仍在运行的进程。少数离开 agent 的系统程序可能找不到。」`unknown` 显示「无法确认」，并禁用继续（M6 之后还有合并和保存）。`stopping` 显示「正在停止」。
- **不可用的功能**（只看能力，不看名字）：

| 能力 | 界面 |
| --- | --- |
| `midTurnMessages` 是 `unused` 或 `unsupported` | 「立即发送」和 `⌘/Ctrl+Enter` 不可用，说明「这个 agent 不能在一轮中途接收消息，消息会排队」。M5 里三种 agent 都是这样，所以 v0.1 实际上不会出现「立即发送」（原型总是显示它，ui-design 第 8 节已说明这不代表真实情况） |
| `resumesSession: false` | 停止或重启后「继续」的说明写「不能恢复原来的会话。继续时开新会话，并带上团队的状态」。**dsh 显示「重启后恢复：不可用」**。M5 里 Claude 和 Codex 也声明为 `false`，所以它们的说明相同 |
| `roles` | 选主 agent、换执行 agent、选审阅 agent 时，不能担任的角色不可选，并说明原因（dsh 只能执行） |
| `gateStrength` | 每个 agent 旁边标出：`full`「每条命令和改动都先问你」；`cooperative`「协作式：只能看到 agent 自己发出的审批请求」 |
| `approvalKinds`、`denyNoteInReply` | 审批卡片的拒绝说明：不能放在回复里的，写「说明会作为下一条消息发给它」 |
| `available: false` | 项目区和选 agent 时显示「不可用」和原因（见 3.4） |

- **界面代码不按 provider 名字分支**：除了 `text/` 里的显示名表，`apps/web/src` 里不能出现 `claude`、`codex`、`dsh`、`sim-a`、`sim-b` 这些值（和 M5 对 `domain/` 的检查一样，用测试检查）。

### 2.3 键盘、焦点和输入法（`a11y/`）

- **`Enter` 发送，`Shift+Enter` 换行；输入法选字时 `Enter` 不发送**：`compositionstart` 到 `compositionend` 之间不发送；`keydown` 的 `isComposing` 为真或 `keyCode` 为 229 时不发送；Safari 在 `compositionend` **之后**还会再发一次 `Enter` 的 `keydown`，所以 `compositionend` 后的同一轮事件里也不发送。判断写成纯函数，单独测试两种事件顺序。
- 工作时：输入框为空，发送按钮变成停止按钮，停止整个团队前要确认；输入框有内容，`Enter` 加入队列。编辑排队的消息时，输入框已有内容就和它交换。
- `Esc` 关闭对话框、任务列表或右侧面板，**不停止 agent**。
- 打开右侧面板后焦点移到面板；关闭后回到打开它的按钮。
- **新事项出现时不移动焦点、不改输入框的内容和光标位置、不打断正在进行的输入法组合**，只更新数量和提醒屏幕阅读器。用户处理完一项后，焦点移到下一项的**标题**（`tabindex="-1"`），不是「批准」按钮，避免连按 `Enter` 误批准。
- **批准没有快捷键**：只能把焦点移到按钮上再按。默认只允许一次，显示完整命令、工作目录和原因。
- **屏幕阅读器**：页面加载时就有一个 `role="status"`（`aria-live="polite"`）的区域；新事项、状态变化、发送结果写进这个区域，例如「新的待处理事项：后端实现请求运行命令。共 2 项。」用 `polite`，不用 `alert`，不打断用户正在读的内容。表单错误用 `role="alert"`（原型的做法）。

### 2.4 样式

- 系统字体、C3Code 的绿色强调色（原型的 `--accent`）；不用 Claude 的名称、标志、图标、专用字体或标志性配色（ui-design 第 1 节）。
- 颜色变量放在 `tokens.css`，浅色和深色两套，跟随系统的 `prefers-color-scheme`；不加手动切换（v0.1 没有设置页）。
- 不用持续播放的动画；`prefers-reduced-motion` 时去掉所有过渡。
- 窄屏（< 821px）时左右两侧改为覆盖面板；输入框始终可见，上方内容在自己的区域里滚动。

### 2.5 开始前的说明

v0.1-plan 第 8 节要求团队开始工作前显示、用户确认后才开始。M5 里主 agent 在 `CreateTeam` 时就启动，执行 agent 和审阅 agent 在计划确认（`DecidePlan` 批准）后才启动；dsh 只能做执行 agent。所以说明分两处（决定 5）：

1. **新任务页，第一次发送前**（主 agent 要启动了）：
   - 多个 agent 会同时消耗订阅额度或费用；v0.1 的数量、时间限制**不是费用上限**（4.3）。
   - 主 agent 自带的子 agent 或委派关不掉时，说明哪些不受 C3Code 管理（4.3）。
2. **确认计划的卡片里，「确认计划并开始」按钮上方**（执行 agent 和审阅 agent 要启动了），按计划里用到的 agent 列出：
   - 有 `cooperative` 的 agent：「C3Code 只能看到它自己发出的审批请求。没有审批的改动，会在结束后列出，由你确认。」
   - 用到 dsh：「它的沙箱不限制网络。它运行每条命令、每次写文件前都要你批准。它发出的内容会发到 DeepSeek。」
   - 能力里 `resumesSession: false` 的：「重启后恢复：不可用。」（dsh 一定显示）
   - 自带的委派、子 agent 关不掉的，列出来。

说明的内容来自 server 声明的固定编号（第 3.4 节），界面把编号换成上面的文字，不看 agent 的名字，也不显示 agent 发来的文字。确认计划就是确认这些说明；换了 agent、调整了计划后，按新计划重新显示。

### 2.6 文字规则

- 禁用：「已验证」「已确认全部退出」「没有遗留的进程」。结果始终标为「未验证」（3.2 第 8 步）。
- agent 说「测试通过」时写成「测试 agent 表示已通过。C3Code 没有独立运行测试」（4.2）。
- agent 的原话（总结、审阅意见、问题）**原样显示**，放在标明来源的引用块里（「来自 独立审阅 的原话」），不替换里面的词，也不和 C3Code 自己的结论混在一起（决定 9）。
- 「已交付」旁边写「不代表结果正确」（4.2）。

## 3. server 要补的部分

M5 的契约够显示团队、计划、审批、问题、消息、故障、没有审批的操作和范围检查；下面这些是界面需要、M5 还没有的。都按 M5 的做法写：严格解码、契约的 JSON Schema 重新导出、路由表安全测试自动覆盖新路由、模拟 agent 的端到端测试。**它们会改 `packages/contracts` 和 `apps/server`，M6 也会改，所以等 M6 的契约改动合并后再做，基于新的 `main`**（决定 6）。

### 3.1 浏览器怎样打开界面（决定 4）

M5 只有 `POST /auth/session`：拿一次性启动凭据（`Authorization: Bearer`）换会话 cookie；凭据写在只有当前用户能读的文件里，**不打印、不放进 URL**。M5 的 server 不提供网页文件，浏览器也拿不到这个凭据。建议做法：

- `pnpm c3code open`：读凭据文件，用系统浏览器打开 `http://127.0.0.1:<端口>/auth/launch#<凭据>`。**`#` 后面的部分浏览器不会发给 server**，不进 server 的日志。
- `GET /auth/launch`：和 `/auth/session` 一样不查会话、但查 `Host` 和 `Origin`；返回一个**固定的小页面**（没有数据、没有其他脚本）。页面读出 `#` 后的凭据，**先用 `history.replaceState` 从地址栏和历史记录里去掉**，再 `POST /auth/session`（浏览器带 `Origin`，只拿到 `HttpOnly`、`SameSite=Strict` 的 cookie），然后跳到 `/`。
- 网页文件（`apps/web` 的构建产物）由 server 在 `/` 下提供，**放在 `guard` 后面**，和其他路由一样要会话。响应加 `Content-Security-Policy`：脚本、样式只来自本站，`connect-src` 只有本站的 `ws:` 地址。
- 启动凭据用掉或过期后，server 生成新的、写回同一个文件（仍然一次性、5 分钟），这样换浏览器或 server 重启后，再运行一次 `pnpm c3code open` 就行。
- 只用 `127.0.0.1`。`localhost` 的 cookie 是另一份，`open` 不用它。
- 开发时：模拟模式用 Vite 开发服务器，不连 server；连真实 server 时用构建后的文件，由 server 提供（同一个地址，`Origin` 检查照常）。**不用会改写 `Origin` 的开发代理**，避免习惯绕过检查。M0 的 Vite 代理在 M5 的规则下会被拒绝（403），这是预期的。

### 3.2 事件时间

`EventEntry` 只有 `seq`。界面要显示「最后更新时间」（4.3）和决定记录的时间。加 `at`（server 提交时的时间，ISO 字符串）：事件表加一列（迁移版本 +1），`WatchTeam` 和 `GetTeam` 带出来。时间只用来显示，不参与规则。

### 3.3 界面缺的用户命令

ui-design 要求、M5 的 `UserCommand` 里没有的：

| 命令 | 依据 | 规则 |
| --- | --- | --- |
| `StopAgent { agentId }` | 3.3「单独停止了一个 agent」 | 和停止团队一样经过 `StopLaunch`；停止后由用户选择：继续这个任务、调整计划、停止整个团队 |
| `EditQueuedMessage { messageId, text }`、`DeleteQueuedMessage { messageId }` | 4.1「排队的消息……可以编辑或删除」 | 只对还没开始发送的（`queued`、`unsent`）；正在发送的拒绝 |
| `SendToAgent { agentId, text }` | 4.1「用户可以直接给某个 agent 发消息，主 agent 也会收到」 | 同一条消息也排给主 agent |
| `DecidePlan` 加 `providers`（每项任务换 agent） | 3.2 第 2 步「可以更换每项任务使用的 agent」 | 只能换成有这个角色的 agent（看能力）；换了以后要重新显示开始前说明 |

如果你想缩小 M7，可以把这几项留到 v0.2，界面里显示为不可用，但这会改 ui-design 6.2 的范围（决定 6 的 B）。

### 3.4 能力之外的声明

`ProviderInfo` 加两个字段，都是**固定的编号**，不是自由文字：

- `notices`：开始前要说明的事，例如 `cooperative-gate`、`network-not-sandboxed`、`every-action-asks`、`content-to-deepseek`、`own-subagents-not-managed`。在适配器的声明表里写（和 `capabilities` 放在一起），界面只认编号。
- `unavailableReason`：`not-configured`，或 preflight 的固定原因（例如 dsh 插件缺失、版本不对）。界面据此写「怎么处理」。

主 agent 自带的子 agent 能不能关掉，要按 M3、M4 的实际设置核对后写进声明；核对不了的写成 `own-subagents-not-managed`。

### 3.5 M6 提供、M7 显示

项目信息（仓库、当前分支、有没有未提交的改动）、每个 agent 的改动、合并后的改动和来自哪个任务、冲突的两份内容、超出范围的确认、没有审批的改动（ACP 的退出检查）、审阅「已过期」、合并和保存前再次检查的结果、保存到新分支。**这些的契约由 M6 定**。M7 先在 `fixtures/` 里按界面需要的形状写模拟数据（只在 `apps/web` 里，不进 `packages/contracts`），M6 的契约合并后改成用它，差别记进报告。

## 4. 做的顺序

每一步结束时 `pnpm check` 通过（Node 26）才做下一步；有 e2e 之后，`pnpm e2e` 也要通过。

1. **骨架**：`apps/web`，从 M0 的网页开始；根目录的 `typecheck`、`typecheck:plain`、`test`、`build` 加上 web；安装第 8 节同意的包（照常检查完整性、发布时间和最近改动）。
2. **数据层**：RPC 客户端、重连、模拟传输；`fixtures/` 先放原型的 10 个场景，再加原型没有展示的：失败、等主 agent、审阅过期、超出范围、正在停止、进程仍在运行、最后更新时间、项目和登录问题、调整计划后重新确认、dsh 在计划里（说明齐全）。每份都用 contracts 解码。
3. **`model/` 和 `text/`**：纯函数和单元测试，包括禁用词、名字分支、输入法判断。
4. **布局和组件**：按原型；浅色和深色的颜色变量。
5. **键盘、焦点、live region**。
6. **模拟模式的 e2e**：全部场景；键盘、输入法（模拟事件）、焦点、屏幕阅读器区域、浅色深色、三种尺寸、禁用词、无障碍规则。
7. **server 补充**（第 3 节）：等 M6 的契约合并后做，每项带 M5 风格的测试。
8. **真实 server 的 e2e（M6 之前能做的部分）**：`pnpm c3code open` 的流程；模拟 agent（`sim-a`、`sim-b`）和 M5 的三种回放（包括 Claude 主导、dsh 执行、Codex 审阅，用来检查 dsh 的说明来自真实的声明）。
9. **手动检查第 1 轮**（第 5.1 节）。
10. **M6 合并后**：改动、冲突、合并、保存的视图换成 M6 的契约；真实 server + 临时 Git 仓库的 e2e；第 6 步的全部检查在 Git 场景上重跑；手动检查第 2 轮（只查 Git 场景）。
11. Node 24 上完整跑一次；写 `M7-REPORT.md`。

## 5. 怎样算通过

和 v0.1-plan 第 8 节一致，写成可以检查的条件。「M6 前」表示用模拟数据和真实 server（模拟 agent、回放）就能通过；「等 M6」表示要 M6 的真实改动和冲突。**两列都通过，M7 才算通过。**

| # | 条件 | 怎样测 | M6 前 | 等 M6 |
| --- | --- | --- | --- | --- |
| 1 | **只用键盘完成核心流程** | Playwright：测试辅助函数只提供 `keyboard`，用到鼠标就失败。流程：新任务 → 输入目标 → 读开始前说明 → 确认计划 → 批准一项、拒绝一项并写说明 → 回答问题 → 打开、关闭团队消息（焦点回到原处）→ 停止团队（确认）→ 继续 → 查看结果 → 查看合并后的改动 → 处理冲突 → 保存到新分支。每一步检查焦点在哪里、有可见的焦点框 | 到「查看结果」为止，模拟和真实 server 各跑一次 | 改动、冲突、保存三步 |
| 2 | **中文输入法选字时 `Enter` 不发送** | 自动：单元测试覆盖 Chrome 和 Safari 的两种事件顺序；Playwright 在 Chromium 里用 CDP 的 `Input.imeSetComposition` 做真实的组合输入，在 WebKit 里发同样顺序的事件；检查没有发送、文字完整。手动：macOS 自带拼音，在 Safari 和 Chrome 各输入一句，选字时按 `Enter` | 全部 | — |
| 3 | **屏幕阅读器能读到新事项** | 自动：`role="status"` 区域在页面加载时就存在；新事项、状态变化后区域里有对应的文字；axe 的规则全部通过（`wcag2a`、`wcag2aa`）。手动：VoiceOver + Safari，在输入框里打字时来一项审批，听到提醒，且输入没有被打断 | 全部 | Git 场景重跑 axe |
| 4 | **浅色和深色都实际测试过** | 自动：Playwright 分别用 `colorScheme: light` 和 `dark`，在 Chromium 和 WebKit 里打开全部场景，axe 的对比度规则通过（≥ 4.5:1），并保存截图；检查深色下确实用了深色的颜色变量（读计算后的背景色）。手动：macOS 切到深色模式，在 Safari 里看一遍主要场景（原型只测过浅色，ui-design 第 8 节） | 全部 | Git 场景 |
| 5 | **新事项不打断输入，不移动焦点** | Playwright：焦点在输入框，打了一半字（也在输入法组合中途），这时推送一项审批、一个问题、一个状态变化：焦点、输入框的内容、光标位置、滚动位置都不变，组合没有中断；待处理事项的数量变了。处理完一项后，焦点移到下一项的标题，不是「批准」按钮 | 全部 | 冲突事项 |
| 6 | **不出现「已验证」「已确认全部退出」** | 自动：①扫描 `text/` 和 `apps/web/src` 的字符串；②Playwright 在每个场景里取页面文字、`aria-label`、`title`、live region 的全部历史，C3Code 自己的文字里不能有这些词（「没有遗留的进程」同样禁用）；③停止和中断场景里必须有 4.3.1 的原文；④结果始终标「未验证」。agent 原话里带这些词时，只能出现在标明来源的引用块里（决定 9） | 全部 | 合并、保存场景 |
| 7 | **开始前的说明** | Playwright：计划里有 dsh 时，确认按钮上方有三条说明（沙箱不限网络、每条命令和写入都要批准、内容到 DeepSeek）、`cooperative` 和「重启后恢复：不可用」；没有 dsh 时没有这些。真实 server：用 Claude 主导、dsh 执行、Codex 审阅的回放，说明来自 `ListProviders` 的声明；确认前 dsh 没有启动（`AgentRequested` 之后没有 `LaunchStarting`） | 全部 | — |
| 8 | **能力和不可用的功能** | 单元测试：2.2 的表逐行；把一个模拟 provider 的能力改掉（M5 的 `capabilityOverrides`），界面跟着变。检查 `apps/web/src` 里除了显示名表没有 provider 名字 | 全部 | — |
| 9 | **本机安全下能用** | 真实 server：`pnpm c3code open` 打开后能用；地址栏和历史记录里没有凭据；`localStorage`、`sessionStorage` 里没有凭据；同一个凭据第二次用、过期后用都失败，页面给出「重新运行 `pnpm c3code open`」；server 重启后页面不反复重试；从别的端口（另一个 Origin）打开的页面连不上 `/rpc`；网页文件不登录拿不到（401）；CSP 头存在。M5 的路由表安全测试自动覆盖新路由 | 全部 | — |
| 10 | **ui-design 第 5 节的交互** | Playwright：`Enter`/`Shift+Enter`；工作时空输入框变停止按钮、停止要确认；有内容时 `Enter` 排队；编辑排队消息时和输入框内容交换；`Esc` 不停止 agent（检查没有发出 `StopTeam`）；审批没有快捷键；多项时按顺序、无法确认的排最前；排队的消息在停止或重启后标「未发送」、不自动发送 | 全部 | 冲突的顺序 |
| 11 | **布局** | Playwright：375×812、1320×560、1320×860，每个场景、团队条展开和收起：没有横向滚动，输入框始终可见，控制台没有错误（原型第 8 节的检查） | 全部 | Git 场景 |
| 12 | **长对话**（只测量） | 2,000 条消息和 5,000 行改动的模拟数据：打开任务的时间、输入时按键到显示的延迟，写进报告。不设通过线；明显卡顿时停下来问你 | 测 | 改动视图再测 |
| 13 | **检查** | `pnpm check` 和 `pnpm e2e` 在 Node 26 上通过；Node 24 完整跑一次。CI 现在不启动（账单），和 M5 一样以本机结果为证据，报告写明 | 全部 | 全部 |
| 14 | M7 没有运行任何模型 | 只用模拟 agent 和回放；报告写明 | 全部 | 全部 |

### 5.1 手动检查

自动测试测不到真实的输入法、真实的 VoiceOver 和 macOS 的系统深色模式，所以第 2、3、4 条各加一项手动检查。每轮大约 20 分钟，按清单逐项记录「做了什么、看到什么、通过与否」，写进报告：

- Safari 和 Chrome：拼音输入法选字时按 `Enter`、`Shift+Enter`、选字后按 `Enter` 发送。
- VoiceOver + Safari：新审批的提醒；处理完一项后焦点到下一项并读出标题；打开和关闭右侧面板；停止确认框。
- 系统深色模式：新任务、确认计划、等你处理、已停止、重启后恢复，以及 M6 之后的冲突和保存。

谁来做见决定 7。

## 6. 什么时候停下来问你

- M5 的契约或规则不够，要补第 3 节以外的命令或字段；
- M6 的契约和界面需要的形状差别大，要改 ui-design 的交互；
- 要安装第 8 节以外的包，或者要下载浏览器以外的东西；
- 某个交互在 Safari 和 Chrome 里做不到一致，要改 ui-design 第 5 节；
- 发现 M5 的本机安全有问题，要改已经通过的做法；
- 长对话明显卡顿，要决定是否在 v0.1 加虚拟列表。

## 7. 风险

| 风险 | 处理 |
| --- | --- |
| M6 的契约还没定，界面的 Git 部分可能返工 | Git 部分先只在 `apps/web/fixtures` 里写模拟形状；M6 的契约合并后再接；差别写进报告。第 5 节把 M6 前后分开 |
| M7 和 M6 同时改 `packages/contracts`，合并冲突 | 第 3 节的 server 补充等 M6 的契约合并后再做；M7 的第 1–6 步只改 `apps/web` 和根目录的脚本 |
| Playwright 的 WebKit 不等于 Safari，模拟的输入法事件不等于真实输入法 | 自动测试之外，第 5.1 节在真实 Safari、真实拼音输入法上手动检查 |
| 屏幕阅读器的行为不稳定，自动测试只能检查 live region 的内容 | 手动 VoiceOver 检查；结果如实写，不把自动检查写成「屏幕阅读器测试通过」 |
| 模拟数据和真实 server 走样 | 模拟数据用 contracts 严格解码；第 8 步在真实 server 上重跑主要流程 |
| 一次性凭据在 `#` 里，页面脚本出错时可能留在地址栏 | 页面第一件事就是 `replaceState`；测试检查历史记录；凭据本来就一次性、5 分钟过期 |
| 浏览器下载很大，且 `ignoreScripts` 下不会自动下载 | 用明确的命令单独下载，下载前问你（决定 3） |
| GitHub Actions 不启动 | 本机照常跑 Node 26 和 24；报告写明 CI 没跑 |
| 长对话和大量改动的性能没有测过（ui-design 第 8 节） | 第 5 节第 12 条测量；v0.1 不预先加虚拟列表 |

## 8. 你的决定（2026-12-06）

> 你的原话：「Approve all」。1 批准，包括第 5 节的通过条件和「M6 前 / 等 M6」的划分；2–9 都选 **A**。第 2、3 项的包按这个决定安装，照常先检查；**Playwright 的浏览器下载仍要单独问你**；第 5.1 节的手动检查由你做。`packages/contracts` 和 `apps/server` 等 M6 的契约改动进了 `main` 再动（第 4 节第 7、10 步）。下面保留原来的内容。

1. **批准这份计划**，包括第 5 节的通过条件和「M6 前 / 等 M6」的划分。

2. **Web 技术栈**。
   - **A（建议）**：用 M0 已经验证、你已经同意过版本的组合：React 和 React DOM 19.3.0、`@vitejs/plugin-react` 6.1.2、`@effect/atom-react` 4.1.7（和 `effect` 同版本）、`scheduler` 0.28.0、`@types/react` 和 `@types/react-dom` 19.3.0，加上已有的 Vite 8.3.6、Vitest 5.1.1。RPC 用 `effect` 自带的 `AtomRpc`、`RpcClient` 和 `Socket`（M0 的做法）。样式用原型的 CSS 变量，普通 CSS；**不加路由包、Tailwind、组件库和 diff 渲染库**（任务切换用 URL 的 hash，改动用等宽文字加 `+`/`-` 标记显示）。这些版本都加进根目录的 catalog。
   - **B**：在 A 的基础上加 TanStack Router 1.170.10 和 Tailwind 4.3.5（release-plan 4.4 记的起点），更像 T3。多两组依赖要升级，界面只有一个主视图，用处不大。

3. **测试工具**。
   - **A（建议）**：Vitest 跑纯函数（Node 里，不用 jsdom）；**Playwright Test** 跑 e2e，浏览器用 Chromium 和 WebKit；**`@axe-core/playwright`** 检查无障碍规则和对比度。版本在安装时选「已发布超过 24 小时的最新稳定版」（`minimumReleaseAge`），安装前照常检查完整性、发布时间和最近改动。浏览器用 `playwright install chromium webkit` 单独下载，**下载前告诉你文件名、来源和大小，再问你**。
   - **B**：Vitest 的浏览器模式（`@vitest/browser` 加 Playwright 驱动）跑组件测试，再加 Playwright Test 跑 e2e。和 T3 更像，但多一组包，e2e 仍然需要 Playwright。
   - 不建议用 jsdom 或 happy-dom：测不了布局、颜色、输入法和滚动。

4. **浏览器怎样拿到会话**（第 3.1 节）。
   - **A（建议）**：`pnpm c3code open` 打开 `/auth/launch#<凭据>`；只有这个固定页面不查会话（和 `/auth/session` 一样，查 `Host`、`Origin`）；凭据不发给 server 的 URL，不进历史记录；网页文件仍然要会话。
   - **B**：`GET /auth/launch?c=<凭据>`，server 换好 cookie 后跳到 `/`。不需要不查会话的页面，但凭据出现在发给 server 的 URL 和浏览器历史里（已经用掉、5 分钟过期，所以不能再用）。
   - 不建议让你把凭据粘贴进页面。

5. **开始前的说明放在哪里**（第 2.5 节）。
   - **A（建议）**：主 agent 的说明在新任务页、第一次发送前；执行和审阅 agent 的说明在确认计划的卡片里、确认按钮上方。确认计划就是确认说明，一次只有一个主要操作。
   - **B**：确认计划后再弹一个确认框，勾选「我已了解」才开始。多一步，但确认更明确。

6. **server 的补充**（第 3 节）。
   - **A（建议）**：M7 做第 3.1–3.4 节，等 M6 的契约改动合并后基于新的 `main` 做，每项带 M5 风格的测试。M7 的第 1–6 步不碰 `packages/contracts` 和 `apps/server`。
   - **B**：只做 3.1、3.2、3.4；3.3 的四个命令（单独停止、编辑和删除排队消息、直接给某个 agent 发消息、确认时换 agent）留到 v0.2，界面显示为不可用。M7 小一些，但这改了 ui-design 6.2 的范围，要记进 v0.1-plan。

7. **手动检查谁来做**（第 5.1 节）。
   - **A（建议）**：你按清单做，每轮约 20 分钟，共 2 轮（M6 前、M6 后）；我准备清单、记录结果。真实输入法和 VoiceOver 的声音由你判断最可靠。
   - **B**：我用电脑操作功能做：切换输入法、打开 VoiceOver 和它的字幕面板、切换深色模式。要你授权这些应用，而且会改系统设置（每次单独问你）；VoiceOver 只能看字幕，听不到声音。

8. **支持哪些浏览器**。
   - **A（建议）**：v0.1 在 macOS 上支持 Safari 和 Chrome；自动测试用 WebKit 和 Chromium，手动检查用 Safari 和 Chrome。Firefox 不测，也不承诺。
   - **B**：加上 Firefox（Playwright 的 Firefox，多一个浏览器下载，手动检查多一轮）。

9. **agent 原话里出现「已验证」这类词**（第 2.6 节）。
   - **A（建议）**：通过条件第 6 条只管 C3Code 自己的文字。agent 的原话原样显示，放在标明来源的引用块里（「来自 独立审阅 的原话」），旁边不加 C3Code 的结论；测试检查这些词只出现在引用块里。
   - **B**：把 agent 原话里的这些词遮掉或替换。界面上一定不出现，但改了 agent 的原话，不能作为记录。

### 8.1 之后的决定（2026-12-07）

> 你的原话：「dont test chinese」。第 5.1 节的手动拼音检查（M7-CHECKLIST-1 和 M7-CHECKLIST-2 的 A 节）不做。通过条件第 2 条只留自动部分：单元测试（Chrome 和 Safari 的两种事件顺序）、Chromium 里用 CDP 的真实组合输入、WebKit 里同样顺序的事件。

> 第 1 轮手动检查：你选择由主会话在 Claude 桌面 App 的内置浏览器（Chromium）里做，用英文打字。VoiceOver 实际读出的声音没有检查，改为检查读屏区域的内容和时间。结果记在 M7-CHECKLIST-1 的「记录」里。

> 大的「合并后的改动」（M7-REPORT 第 4 节）：你选了 B，「Fix in v0.1」。改动面板分段显示：先画不超过 500 行的整个文件（至少一个），下面一个按钮说还有几个文件、几行没有显示，按一下画下一段，焦点到新一段的第一个文件。不加新包。前后的数字都用 `MEASURE=1` 在两个浏览器里量，记在报告第 4 节。
