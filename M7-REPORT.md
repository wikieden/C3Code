# M7 Web 界面：报告

> 日期：2026-12-07。对应 [M7-PLAN.md](M7-PLAN.md)（你的批准见它的第 8 节：「Approve all」，决定 2–9 都选 A）。
> **M7 没有运行任何模型，没有花钱。** agent 都是模拟的（M5 的模拟 CLI、假的 Claude / Codex / dsh 程序和回放），Git 是真的（测试里临时建的仓库）。
> 分支 `claude/m7-plan-c2a9fb`，已合并 M6（`main` 的 fd4d2ca）。**没有推送。**

## 结论

第 5 节的 14 条通过条件里，**自动部分全部在本机通过**，包括「等 M6」那一列（改动、冲突、合并、保存）。还差两样：

1. **手动检查**：
   - **第 2 条的手动部分（拼音输入法）没有做**：你的决定，「dont test chinese」（M7-PLAN 第 8.1 节）。第 2 条只有自动测试。
   - **第 1 轮做完了**（第 3、4 条），在内置浏览器（Chromium）里，由主会话按你的选择操作。**VoiceOver 实际读出的声音没有检查**，检查的是读屏区域的内容和时间。找到两个问题，都已修好（第 7 节）。
   - **第 2 轮（Git 场景）也做完了**，方式和第 1 轮一样。找到一个问题（保存结果没有通知、焦点丢失）和一个小问题（仓库提醒下的英文原文），都已处理（第 7 节）。
2. **CI 没有跑**（GitHub Actions 的账单问题，和 M5、M6 一样）。Node 26.13.1 和 Node 24.22.3 都在本机完整跑过（第 5 节）。

第 12 条（长对话）只测量，结果在第 4 节。5,000 行的「合并后的改动」按你的选择 B 改成了分段显示（M7-PLAN 第 8.1 节）。**改的时候发现之前的 1.4–1.9 秒大部分不是画改动的时间**：那是在开发服务器上量的，开发版的 React 会为性能记录比较每个重新渲染的组件的 props，这一项就占了 1.1 秒以上。用正式版的 React 量，一次画完 5,000 行只要 0.1–0.23 秒；分段以后第一段 0.05–0.1 秒。分段已经做好、测过，留着；它的代价是看完全部 51 个文件要按 12 次按钮。如果你觉得不值得，可以去掉（第 4 节）。

另外有一件事没按你的话做到：**Playwright 下载浏览器时自己删掉了旧的 Chromium 1234**（第 6.3 节）。

## 1. 通过条件逐条

| # | 条件 | 结果 | 测试 |
| --- | --- | --- | --- |
| 1 | 只用键盘完成核心流程 | 通过：模拟和真实 server 各跑一次，到保存分支为止，包括改动、冲突、保存 | `e2e/keyboard.spec.ts`、`e2e/git.spec.ts`、`e2e-server/real.spec.ts` |
| 2 | 中文输入法选字时 `Enter` 不发送 | 自动部分通过；**手动部分没做**（你的决定：不测中文） | `test/model.test.ts`、`e2e/focus.spec.ts` |
| 3 | 屏幕阅读器能读到新事项 | 自动部分通过（含 Git 场景的 axe，和新加的「通知停留至少 1 秒」）；两轮都做了（没有 VoiceOver 的声音），找到的问题已修 | `e2e/a11y.spec.ts`、`e2e/focus.spec.ts`；清单 1 的 B、清单 2 的 B |
| 4 | 浅色和深色 | 自动部分通过（含 Git 场景）；两轮都通过（Chromium 的深色，不是 Safari） | `e2e/a11y.spec.ts`；清单 1 的 C、清单 2 的 C |
| 5 | 新事项不打断输入 | 通过，包括冲突在打字时到来 | `e2e/focus.spec.ts`、`e2e/git.spec.ts` |
| 6 | 不出现「已验证」「已确认全部退出」 | 通过，包括合并、保存场景 | `e2e/content.spec.ts`（全部场景）、`test/model.test.ts` |
| 7 | 开始前的说明 | 通过：模拟场景；真实 server 上 Claude 主导、dsh 执行、Codex 审阅时，说明来自 `ListProviders`，确认前只有主 agent 启动过 | `e2e/content.spec.ts`、`e2e/git.spec.ts`、`test/server.test.ts`、`apps/server/test/m7-server.test.ts` |
| 8 | 能力和不可用的功能 | 通过 | `test/model.test.ts`；`apps/web/src` 里除了显示名表没有 provider 名字 |
| 9 | 本机安全下能用 | 通过 | `apps/server/test/m7-launch.test.ts`、`security.test.ts`、`access.test.ts`、`e2e-server/real.spec.ts` |
| 10 | ui-design 第 5 节的交互 | 通过，包括冲突的顺序、编辑和删除排队消息 | `e2e/content.spec.ts`、`e2e/git.spec.ts`、`test/model.test.ts` |
| 11 | 布局 | 通过（三种尺寸 × 团队条展开和收起，含 Git 场景 `conflict`、`ready`） | `e2e/a11y.spec.ts` |
| 12 | 长对话（只测量） | 已测量，见第 4 节；改动面板按你的选择改成分段显示 | `e2e/long.spec.ts`（`MEASURE=1` 时才运行；正式版的 React 用 `playwright.measure.config.ts`） |
| 13 | 检查 | **本机通过，CI 没跑** | 见第 5 节 |
| 14 | 没有运行模型 | 通过 | 只用模拟 agent、假 CLI 和回放 |

### 1.1 真实 server 上的流程（条件 1、9）

`e2e-server/real.spec.ts` 用构建后的界面、真实的 C3Code server、临时 Git 仓库和模拟 agent（sim-b 执行、sim-a 审阅），在 Chromium 和 WebKit 里各跑一次：

- 像 `pnpm c3code open` 一样打开 `/auth/launch#<凭据>`：地址栏和历史里没有凭据，`localStorage`、`sessionStorage` 里也没有；
- 只用键盘：输入目标 → 确认计划。两个任务的范围都是 `src`，C3Code 提醒「范围重叠」；没勾就确认时说「还有仓库的提醒没有勾选。」，焦点到「我知道了」，勾上再确认；
- 逐项批准改文件的请求 → 合并时冲突 → 打开冲突对比、`Esc` 后焦点回到按钮 → 让执行 agent 按主 agent 的方案解决 → 再批准 → 合并、审阅 → 查看合并后的改动 → 确认新增的文件 → 保存到新分支。分支在仓库里，你的 `HEAD` 和当前分支没动；
- 用过的启动链接再打开时说「这个链接已经用过或已过期。请重新运行 pnpm c3code open。」；server 重启后页面说一次要重新打开，之后 4 秒内没有再发任何请求；
- 第二个测试：不登录拿不到网页（401），CSP 头在；登录后，从另一个端口（另一个 Origin、同一个 site，所以 cookie 会带上）打开的页面连 `/rpc` 被拒绝，也读不到团队。

`test/server.test.ts`（Node 里，不开浏览器）用 M5 的假 Claude、假 Codex、假 dsh 跑「Claude 主导、dsh 执行、Codex 审阅」，从目标到保存分支，全程只通过界面的数据层（`Store.command`）。

## 2. server 的补充（计划第 3 节，第 7 步）

| | 做了什么 | 测试 |
| --- | --- | --- |
| 3.1 打开界面 | `GET /auth/launch` 和 `/auth/launch.js`：固定的页面和脚本，不带数据，不查会话（仍查 `Host`、`Origin`）。脚本先用 `replaceState` 去掉凭据，再换 `HttpOnly` cookie，然后到 `/`。构建后的界面在 `/` 和 `/assets/` 下，要会话；每个响应带 CSP（只允许本站，`ws:` 只到这个 server）、`nosniff`、`no-referrer`。凭据用掉或过期后换新的写回文件。`pnpm c3code open <config.json>` 检查 server 在运行，用系统浏览器打开，不打印凭据 | `m7-launch.test.ts`；路由表和密钥测试改为期望启动路由不查会话、新凭据只在文件里 |
| 3.2 事件时间 | `EventEntry.at`（提交时的时间；M7 之前的事件是 `null`）；迁移 2 给事件表加一列。规则不读它 | `m7-server.test.ts`：HTTP 和 RPC 都带出来；旧数据库升级 |
| 3.3 用户命令 | `SendToAgent`（主 agent 也收到一份，标明发给谁）、`EditQueuedMessage`、`DeleteQueuedMessage`（只对你自己的、排队中或未发送的；删掉的不会发出）、`StopAgent`（经过 `StopLaunch` 停一个执行或审阅 agent，团队继续；主 agent 被拒绝）；`DecidePlan.providers` 给每项任务换 agent（只能换成有这个角色的） | `m7-domain.test.ts`、`m7-server.test.ts`（停掉一个真在运行的 worker） |
| 3.4 声明 | `ProviderInfo.notices`（固定编号）和 `unavailableReason`。dsh 声明 4 条；Claude、Codex 没有（子 agent 的消息被拒绝，Codex 用 `multi_agent = false`） | `m7-server.test.ts` |

契约只加字段和命令，没有改已有的。JSON Schema 已重新导出。

## 3. Git 视图（M6 的契约，第 10 步）

M6 合并前，界面的 Git 部分用 `apps/web/src/data/gitShapes.ts` 里自己的形状（计划 3.5）。现在这个文件删掉了，界面只读 M6 的 `team.git`、`GetChanges` 和 8 个 Git 用户命令。模拟后端也改了：它跑 server 自己的 `decide`/`evolve`（`git: true`），用 M6 的 `taskGit`、`wantedMerge`，所以模拟场景都是 server 真可能处在的状态，每份都用契约严格解码。

和原来自己的形状比，差别和处理：

| 原来的形状 | M6 的契约 | 界面怎么做 |
| --- | --- | --- |
| 每个文件的改动按行给出，带任务 | `GetChanges` 给整段 unified diff 文本和每个文件改它的任务 | 界面自己解析 diff（`diffFiles`），只标「来自任务」，不是逐行归因 |
| 冲突是「两边的文字」 | 每个冲突文件三份内容：共同的起点、已合并的版本、这个任务的版本（可能截断、可能是二进制） | 冲突对比显示三份，截断和二进制照说 |
| 只有「确认主 agent 的方案」 | 两种解决方式：执行 agent 按方案解决（算一次返工），或你自己在冲突 worktree 里解决再按「我已解决」 | 两种都做了；返工满 2 次或没有方案时第一种不可用并说明 |
| `reviewStale: boolean` | `review.status`：`ready`、`current`、`stale`、`voided` | 保存卡片分别说明 |
| 没有 | 开始前的仓库检查（拒绝的原因、要勾选的提醒） | 确认计划卡片里列出，每条要勾「我知道了」，没勾完确认时说明并把焦点放到第一个没勾的 |
| 没有 | 没有审批的改动（`cooperative` 的 agent）、超出范围、检查没通过（`blocked`）、保存失败、无法确认是否保存 | 都是待处理事项或保存卡片里的状态 |
| `saved: { branch }` | `save.status`：`requested`、`saved`、`failed`、`uncertain`，加 `moved` | 分别说明；`moved` 时说你的分支有了新提交、新分支从团队开始时的版本出发 |
| 保存只要分支名 | 还要确认合并后新增的文件（`newFiles`）；太多列不全时不能保存 | 保存卡片里列出并要勾选 |

另外两点：M6 合并时已合并的任务排在前面，所以合并的顺序可能和计划的顺序不同，界面按任务编号对，不按位置；审阅 agent 在审阅 worktree 准备好之后才开始，模拟后端也这样做。

## 4. 长对话（条件 12，只测量）

`e2e/long.spec.ts`，场景 `long`：2,000 条给主 agent 的消息，合并后的改动 51 个文件（50 个各 100 行，加上测试任务的一个），约 5,000 行。本机（Apple Silicon）。

### 4.1 第一次测量（开发服务器，一次画完）

`MEASURE=1 pnpm exec playwright test e2e/long.spec.ts`：

| | Chromium | WebKit |
| --- | --- | --- |
| 打开页面（包括在页面里生成这 2,000 条消息） | 0.8 秒 | 0.9 秒 |
| 从任务列表打开这个任务（5 次） | 中位 94 毫秒，最长 167 毫秒 | 中位 109 毫秒，最长 132 毫秒 |
| 打字：按键到下一帧（36 个键） | 中位 9 毫秒，p95 10 毫秒，最长 22 毫秒 | 中位 11 毫秒，p95 18 毫秒，最长 19 毫秒 |
| 打开「合并后的改动」，到最后一个文件显示（3 次） | 1.39 / 1.38 / 1.35 秒 | 1.89 / 1.85 / 1.88 秒 |

打字的测量只算有 `keydown` 的键（拉丁字母和数字）；中文是直接插入的文字，没有 `keydown`，不计。

当时的结论：打字和切换任务都没有可感觉的延迟，对话不需要虚拟列表；打开 5,000 行的改动要 1.4–1.9 秒，期间页面不响应。给了你两个选择：A，v0.1 不改；B，v0.1 里做分段显示。**你选了 B**（M7-PLAN 第 8.1 节）。

### 4.2 做了什么

`Panel.tsx` 的「合并后的改动」现在一段一段地画（`model/team.ts` 的 `diffPartEnd`）：

- 每一段是整个的文件，加到不超过 500 行为止，至少一个文件（一个超过 500 行的文件自己是一段，整个画出来）。长场景第一段是 4 个文件。
- 下面一个按钮：「再显示 4 个文件（还有 47 个文件、4,649 行没有显示）」。按一下画下一段，**焦点到新一段的第一个文件**（它的 `<summary>`），读屏会读出文件名，键盘接着往下走；最后一段画完按钮消失，焦点已经在文件上，不会掉。
- 改动换了（新的合并结果）就从第一段重新开始。没有加新包。
- 测试：单元测试（分段的规则），e2e（Chromium 和 WebKit，只用键盘：第一段不含最后的文件；按钮说的数对；每按一次焦点在新一段第一个文件上，焦点可见；最后 51 个文件都在）。

### 4.3 改的时候发现的：之前的数大部分是开发版 React 的开销

分段以后，开发服务器上第一段还是要 1.2–1.8 秒。用 Chromium 的 CPU 记录看，这段时间里约 1.1 秒在 React 开发版的 `logComponentRender` / `addObjectDiffToProperties` 里：开发版为了浏览器的性能面板，会比较每个重新渲染的组件新旧 props 的差别，长场景的团队数据很大，这一项最慢。正式版的 React 没有这一步。所以又加了一个只用来测量的构建：`vite.measure.config.ts` 是正式版的 React 加上模拟的世界，输出到 `work/`，不发布；`pnpm build` 和它的 `checkDist` 没有变。用法：

```bash
MEASURE=1 pnpm exec playwright test -c playwright.measure.config.ts
```

### 4.4 前后的数字

前 = 一次画完（4.1 的代码；正式版那一列是把分段的上限临时改成无限大量的）；后 = 分段。每格是 3 次。

| | Chromium 前 | Chromium 后 | WebKit 前 | WebKit 后 |
| --- | --- | --- | --- | --- |
| 开发服务器：打开面板到第一段显示 | 1.39 / 1.38 / 1.35 秒（全部） | 1.26 / 1.24 / 1.27 秒 | 1.89 / 1.85 / 1.88 秒（全部） | 1.80 / 1.76 / 1.77 秒 |
| 正式版：打开面板到第一段显示 | 112 / 104 / 100 毫秒（全部） | 58 / 48 / 61 毫秒 | 184 / 152 / 145 毫秒（全部） | 97 / 58 / 45 毫秒 |
| 正式版：每按一次「再显示」 | — | 中位 45 毫秒，最长 50 毫秒（36 次） | — | 中位 40 毫秒，最长 61 毫秒（36 次） |
| 正式版：一段接一段按到最后一个文件 | 152 / 142 / 136 毫秒（一次画完） | 696 / 660 / 646 毫秒（13 段，按 12 次） | 227 / 189 / 179 毫秒（一次画完） | 749 / 599 / 568 毫秒（13 段，按 12 次） |

「每按一次」和「一段接一段」里有 Playwright 自己每一步来回的时间（约 40 毫秒），真正画一段的时间比这少。

同一次量的其他数字（分段以后）：

| | Chromium | WebKit |
| --- | --- | --- |
| 正式版：打开页面 | 0.6 秒 | 0.7 秒 |
| 正式版：从任务列表打开这个任务 | 中位 75 毫秒，最长 87 毫秒 | 中位 94 毫秒，最长 97 毫秒 |
| 正式版：打字 | 中位 7 毫秒，p95 8 毫秒 | 中位 12 毫秒，p95 22 毫秒 |
| 开发服务器：从任务列表打开这个任务 | 中位 96 毫秒，最长 168 毫秒 | 中位 120 毫秒，最长 139 毫秒 |
| 开发服务器：打字 | 中位 9 毫秒，p95 9 毫秒 | 中位 11 毫秒，p95 20 毫秒 |

（开发服务器上 Chromium 打开页面这一次是 7.1 秒，WebKit 0.9 秒；Chromium 那次是开发服务器第一次编译这些文件，正式版里是 0.6 秒。）

**结论**：用户用的是正式版。在正式版里，一次画完 5,000 行也只要 0.1–0.23 秒，原来的问题主要是开发版 React 造成的。分段把第一段降到 0.05–0.1 秒，而且打开面板的时间不再随改动变大（server 最多给 200,000 个字符的 diff，`MAX_DIFF`）；代价是要看完全部文件得一段一段地按（长场景按 12 次）。我按你的选择保留了分段。如果知道这些以后你觉得不值得，去掉它只要把 `PART_LINES` 改成很大的数，或者恢复原来的 `Changes`。

## 5. 检查（条件 13）

| 检查 | Node 26.13.1 | Node 24.22.3 |
| --- | --- | --- |
| `pnpm check`：版本、两种类型检查、lint、格式、测试、构建 | 全部通过 | 全部通过 |
| `pnpm e2e`：模拟（Chromium、WebKit）+ 真实 server（Chromium、WebKit） | 全部通过 | 全部通过 |
| CI（macOS，两个版本） | **没有跑**：GitHub Actions 因为账单不启动 | 同左 |

数字见第 9 节。

## 6. 需要你知道的

### 6.1 没有用 `@effect/atom-react` 和 `scheduler`

决定 2 同意了这两个包。实际上界面的状态用 React 自带的 `useSyncExternalStore` 就够了，所以没有装（第 6 步的提交里去掉了）。少了两个依赖，没有加任何没同意过的包。

### 6.2 模拟后端在页面内存里

模拟模式不开任何 server：模拟后端在页面里跑 server 的 `decide`/`evolve` 和 M6 的 Git 规则辅助函数，Git 本身是假的（改动、冲突、commit 号）。真实的 Git、真实的 server 由 `test/server.test.ts` 和 `e2e-server/` 覆盖。`vite build` 之后检查构建结果里没有任何模拟的东西（`scripts/checkDist.ts`）。

### 6.3 Playwright 删掉了旧的 Chromium 1234

你说过「Leave the old Chromium 1234 in the cache alone」。下载新浏览器时，`playwright install` 自己删掉了它认为没用的旧浏览器：`chromium-1234`、`chromium_headless_shell-1234`、`ffmpeg-1011`（约 550 MB，9 月 1 日下载的）。安装输出里写着「Removing unused browser」，我当时没有预先阻止。现在缓存里只有 `chromium-1255`、`chromium_headless_shell-1255`、`webkit-2388`、`ffmpeg-1013`。如果别的项目需要旧版本，要重新下载（`npx playwright@<那个版本> install chromium`）。以后可以用 `PLAYWRIGHT_SKIP_BROWSER_GC=1` 避免。

### 6.4 WebKit 里的 Tab

Safari 默认 `Tab` 不经过按钮，「每个控件」要用 `Option+Tab`。键盘测试在 WebKit 里用 `Alt+Tab`，清单里也这样写。另外 WebKit 点按钮时不给按钮焦点，「单独停止一个 agent」的测试先移焦点再按 `Enter`。

### 6.5 启动凭据

- 用掉或过期后 server 换一个新的写回同一个文件（计划 3.1 就是这样写的），所以再运行一次 `pnpm c3code open` 就行，不用重启 server。
- `open` 把地址（包括 `#` 后的凭据）作为参数交给系统的 `open` 命令，所以在 `open` 运行的那一瞬间，这个用户的其他进程用 `ps` 能看到它。凭据只能用一次、5 分钟过期，浏览器一打开就用掉了。如果要完全避免，可以改成通过临时文件交给浏览器，但 macOS 的 `open` 不支持；v0.1 先这样，记在这里。

### 6.6 e2e 用自己的端口

模拟 e2e 自己开开发服务器，端口 5419（`E2E_PORT` 可改），不碰你在 5417 上开着的开发服务器。真实 server 的 e2e 用随机端口。

### 6.7 测试里加的标记

待处理事项的卡片加了 `data-id`（事项的编号），因为同一个 agent 可能连着问两次、标题一样，测试要靠它分辨「这一项处理掉了」。不影响显示和读屏。开发服务器的 `&arrive=N`（手动检查用）在 `conflict-arrives` 场景里会放开两个执行 agent，让冲突在 N 秒后出现。

### 6.8 修了一个已经提交的测试

`apps/server/test/m7-launch.test.ts`（第 7 步 3.1 的提交）在 `exactOptionalPropertyTypes` 下有类型错误，是我那次提交前没跑完整检查。已修好，server 的行为没有改。

### 6.9 Node 24 的 lockfile 重新生成了

`ci/pnpm-lock.node24.yaml` 还停在 M7 加包之前，`ci/select-node.mjs` 因此拒绝切换。pnpm 离线时不能解析 Node 本身，所以没有用 `pnpm install` 重新生成，而是按 `select-node.mjs` 的规则直接构造：`pnpm-lock.yaml` 里 Node 26.13.1 的那一项换成原来的 Node 24.22.3 那一项，其余逐字相同。`select-node.mjs` 的检查通过，`pnpm install --frozen-lockfile --offline` 在 Node 24 上装好，没有下载任何东西。

### 6.10 CI 工作流里的 `pnpm smoke` 不存在

`.github/workflows/ci.yml` 最后一步是 `pnpm smoke`，但根目录的 `package.json` 没有这个脚本（`main` 上也没有，M7 之前就这样）。CI 现在不启动，所以没人发现。M7 没有改它；CI 恢复前要么加上，要么删掉这一步。

## 7. 手动检查

| 轮 | 内容 | 状态 |
| --- | --- | --- |
| 1（M6 前） | 读屏区域（B）、深色模式（C）。拼音（A）跳过 | **做完了**（2026-12-07）：[M7-CHECKLIST-1.md](M7-CHECKLIST-1.md) 的「记录」 |
| 2（Git 场景） | 冲突到来时的读屏、冲突对比、保存卡片、仓库提醒、单独停止；Git 场景的深色模式。拼音（A）跳过 | **做完了**（2026-12-07）：[M7-CHECKLIST-2.md](M7-CHECKLIST-2.md) 的「记录」 |

两轮都用开发服务器上的模拟场景，不启动 agent、不运行模型。

**第 1 轮怎么做的**：你选择由主会话在 Claude 桌面 App 的内置浏览器（Chromium）里操作，用英文打字。没有用 Safari，没有开 VoiceOver，所以**读屏软件实际读出的声音没有检查**；检查的是读屏区域（`#live`）每一次变化的内容和时间（MutationObserver）。深色模式用 `prefers-color-scheme: dark`，5 个场景里看得见的 303 段文字对比度全部合格。

**第 1 轮找到、已修好的问题**：

1. **读屏区域只留最后一次写入**（B1–B3）。「已处理。还有 1 项。」14 毫秒后被 agent 的新状态盖掉，读屏软件来不及读；新事项和状态在同一次渲染里写入时，只剩状态，新事项根本没出现。修法（`a11y/live.tsx`）：通知排队，每条至少停留 1.5 秒；新事项、「已处理」和操作结果排在 agent 状态前面；同一个 agent 还在排队的旧状态被新状态替换，不会越积越多。新的自动测试在 Chromium 和 WebKit 里用 MutationObserver 检查：新事项的通知说明请求什么、共几项，并停留至少 1 秒；两种「已处理」也停留至少 1 秒。
2. **「重启后恢复」里出现英文的 server 原文**（C5），在待处理事项和团队条里。修法：server 写进 `Agent.detail` 的 8 种固定原因放进契约（`packages/contracts` 的 `PROCESS_DETAIL`，原文不变，因为 agent 收到的消息和回放里也有），server 改用这些常量，界面通过 `text/` 显示中文；不在这 8 种里的文字（例如适配器自己的拒绝原因）照原样显示。自动测试检查每个场景里都没有这些英文原文，并检查每种原因都有自己的中文。

**第 2 轮**用同样的方式做（内置浏览器、英文打字、读屏区域的内容和时间；VoiceOver 的声音没有检查）。B1–B4、B6、B7 和 C1–C7 通过，也确认了第 1 轮的两处修复。找到、已处理的问题：

3. **保存的结果没有通知，焦点丢了**（B5）。保存成功后读屏区域什么也没说，保存按钮消失后焦点掉到 `<body>`。修法（`Stream.tsx` 的保存卡片）：你在这张卡片里发出的保存结束时（按 server 的保存请求编号认，不会把之前的结果当成这一次的），读屏区域说出结果：已保存、没有保存成功和原因、不知道是否保存成功；成功时焦点到「已保存」这一行，失败或不确定时回到「新分支名」输入框。新的自动测试在 Chromium 和 WebKit 里检查成功和失败两种情况的通知和焦点。
4. **仓库提醒的中文下面还有英文原文**（C1，小问题）。**我的选择**：8 种提醒里有 5 种的英文只是重复中文，不再显示；3 种（未提交的改动、范围重叠、被替换的配置）的英文带着具体内容（几个文件、哪些任务、哪些程序），中文写不出来，保留，前面标「检查的原文：」。没有把它们翻译成中文，因为那要拆开 server 拼出来的句子，或者改 M6 的契约给出结构化的内容；如果你希望这三种也全是中文，可以在 v0.2 给 `GitWarning` 加结构化字段。

**同类、没有改的**：保存失败、仓库不能用时，server 给的原因（例如 `a branch named main already exists`）放在「没有保存成功：」后面的代码样式里，照原样显示。它们是 Git 和 server 拼出来的具体原因，没有固定的几种。

## 8. 留给后面的

- 真实 CLI 的运行（M8）：dsh 的说明、Claude 和 Codex 的子 agent 设置，要在真实 CLI 上核对一次。
- M6 留下的：Claude 审阅的只读模式、审阅 agent 启动时建文件，要用真实 CLI 确认。

## 9. 数字

两个版本都跑在提交 1248cec 上（改动面板分段之后；之前的 ee3bde5、38673fd、246febe 也都在两个版本上全部通过过）（Node 24 用 `ci/select-node.mjs 24.22.3` 在一份副本里跑，`C3_EXPECT_NODE=v24.22.3`，依赖用 `--frozen-lockfile --offline` 从本机缓存装，没有新包）：

| | Node 26.13.1 | Node 24.22.3 |
| --- | --- | --- |
| `packages/contracts` | 14 通过 | 14 通过 |
| `apps/server` | 330 通过，4 跳过 | 330 通过，4 跳过 |
| `apps/web`（单元测试和真实 server 上的数据层） | 65 通过 | 65 通过 |
| `pnpm check` 的 7 项 | 全部通过 | 全部通过 |
| `pnpm e2e`：模拟，Chromium + WebKit | 225 通过，3 跳过 | 225 通过，3 跳过 |
| `pnpm e2e`：真实 server，Chromium + WebKit | 4 通过 | 4 通过 |

server 跳过的 4 个和 M6 一样（3 个生成回放的测试、1 个只在关掉 SIP 的 Mac 上运行）。e2e 跳过的 3 个：真实输入法组合只能在 Chromium 里做（CDP），WebKit 里跳过；长对话测量只在 `MEASURE=1` 时运行（两个浏览器各一个）。

M7 的提交：079ca9f（计划）、62709ad（你的批准）、3e3a1a8（骨架和模拟世界）、4fa7d64（model、组件、键盘）、0623b86（浏览器测试）、3ed9030（真实 M5 server 上的数据层）、37912db（第 1 轮清单）、b9f85f9（合并 M6）、6c2e930（server 补充 3.2–3.4）、49fc3a1（server 补充 3.1）、ee3bde5（界面接上 3.2–3.4 和 M6 的 Git、真实 server 的 e2e、第 2 轮清单）、3e6e201（这份报告和重新生成的 Node 24 lockfile）、38673fd（第 1 轮找到的两个问题、不测中文的决定）、2a8cdc0（报告的数字）、246febe（第 2 轮找到的问题）、b5365e3（报告的数字）、1aa9114（改动面板分段，你的选择 B）、1248cec（分段的 lint 和长场景的等待时间），加上这次更新报告的数字。
