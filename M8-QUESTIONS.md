# M8 第 6 节：只有你能做的事（草稿）

> 日期：2026-12-06。对应 [M8-PLAN.md](M8-PLAN.md) 第 6 节。这里是 C3Code 准备的问题和信件草稿，**由你决定是否、何时、向谁发出**；C3Code 不会代你发送。
> 依据：[接入检查](work/m1-collab/results/CLI-FINDINGS.md) 第 2 节（2026-12-01 读的官方文档），[ACP 接入检查](work/m1-collab/results/ACP-FINDINGS.md) 2.6，[release-plan.md](release-plan.md) 4.4。**文档可能已经改过，发出前请再看一遍链接里的原文。**
> 不是法律意见。2026-12-08 重新核对过一次，结果见第 6 节。

## 回复（2026-12-21）

你说 Anthropic 已经回复，确认我们的请求可以。**v0.1 的这个发布条件满足。** 回信原文没有放进仓库，C3Code 也没有看到，所以这里不写它具体同意了哪几项、有没有附加条件。因此先保持原来的做法，直到按原文逐项核对过：

- Claude 默认用 API key，订阅登录是用户自己选的选项；
- 不把 Agent SDK 打包进 app 或安装包，由用户自己的 `pnpm install` 从 npm 下载（信里的第 3 个问题）；
- 文档和发布说明不写「经 Anthropic 认可」一类的话。

## 你的决定（2026-12-08）

- **第 4 项：免费、开源，Apache-2.0。** 仓库根目录加了 `LICENSE`（Apache-2.0 原文，和 apache.org 的文件逐字节相同），各 `package.json` 写了 `"license": "Apache-2.0"`。
- **第 1、5 项：先在 v0.1 里接上 Claude 的 API key，再发信。** `pnpm c3code init` 默认让 Claude 用 `ANTHROPIC_API_KEY`（只交给 Claude 的 bridge），`--claude-auth subscription` 仍可用订阅。这推翻了 2026-12-07 的「这个版本不测」。API key 的真实运行要花 API 费用，运行前单独问你。信由你发出（第 1 和 5 节，许可证一行已填）。
- **第 2 项**：免费、开源、本地运行，按 OpenAI 的说明不用申请（第 6 节核对过）。**有结论。**
- **第 3 项**：条款已重新核对（第 6 节）。界面上 dsh 的名字「DeepSeek Harness」**保持不变**（你的决定）。**有结论。**
- **M8 通过条件 6**：CI 不能运行，你接受本机在 Node 26.13.1 和 24.22.3 上的结果（同 M5–M7）。

## 建议的顺序

1. **先定许可证和收费方式**（第 4 项）：Anthropic 和 OpenAI 的回答都取决于它。
2. 再发第 1 项（Anthropic）和第 5 项（Agent SDK 分发，可以放在同一封信里）。
3. 第 2 项（OpenAI）在许可证定下后核对；免费、开源、本地运行时看起来不需要申请。
4. 第 3 项（DeepSeek、Antigravity）只需要你重新读一遍条款。

## 1 和 5. 给 Anthropic 的信（英文草稿）

收件方：Anthropic 的商务或开发者支持（具体地址由你选择）。

> Subject: Using the Claude Agent SDK with a user's own Claude Code installation in a local open-source app
>
> Hello,
>
> I am building C3Code, a local application that coordinates several coding agents (Claude Code, Codex, and others) on the user's own machine. It runs entirely on the user's computer; there is no hosted service. C3Code is free and open source under the Apache License 2.0; we do not charge for it and do not resell or pay for Claude usage. Each user brings their own Claude credentials.
>
> C3Code uses the Claude Agent SDK to start the Claude Code program that the user has installed themselves. By default it signs Claude Code in with the user's own Anthropic API key (ANTHROPIC_API_KEY from the user's shell, passed only to Claude Code). As an option, the user can instead let Claude Code use the Claude subscription they already signed in to with Claude Code's own sign-in. C3Code does not collect, store or forward Claude.ai credentials, and does not modify Claude Code.
>
> Before our first release we are also moving to a second way of running Claude Code, which would become the default: C3Code starts the user's own `claude` program in a terminal inside C3Code, exactly as if the user had started it themselves. The user sees Claude Code's own interface and can type into it, and Claude Code uses whatever sign-in the user set up (their subscription or an API key). C3Code hands Claude Code the task as its first prompt, and adds a hook to the user's `~/.claude/settings.json` (with a backup; removed on uninstall). Outside C3Code the hook does nothing; inside, it reports Claude Code's status to C3Code on the same machine and, when the user chose to approve actions, lets the user answer permission prompts from C3Code's window. The Agent SDK path stays as an optional chat view.
>
> We would like written confirmation on these points before our first release:
>
> 1. Is it permitted for C3Code to drive, through the Agent SDK, a Claude Code installation that the user signed in to with their own Claude subscription? Or must C3Code require an API key (or linked billing)?
> 2. If C3Code supports only API keys, does that conflict with the requirement not to remove or restrict Claude Code's sign-in methods when running Claude Code inside a product?
> 3. May we distribute the Claude Agent SDK package together with C3Code (for example as an npm dependency installed with our app), or should users install it themselves?
> 4. Is the terminal setup above (the user's own `claude` in a terminal, with their own sign-in, including a Claude subscription, plus a status and permission hook) permitted for a free, open-source local app like C3Code?
> 5. Is there anything else we must show users or agree to (for example the commercial terms) for these setups?
>
> Thank you.

**2026-12-08 照 Orca 的路线改了信**（[ORCA-ROUTE-PLAN.md](ORCA-ROUTE-PLAN.md)，你选了完全照 Orca，v0.1 等它做完）：加了终端里运行 `claude` 和全局 hook 的说明，以及第 4 个问题。**你的决定（2026-12-08）**：API key 的真实运行从 M8 去掉；信由你发出，发出后 M8 算完成（**你已于 2026-12-08 发出**），Anthropic 的回复改为 v0.1 的发布条件。

**2026-12-09 又发了一封**：仓库公开后，你把重写的英文版发到了 sales@anthropic.com（这个地址见 Anthropic 在 AWS Marketplace 上的 Claude for Enterprise 页面；Claude Code 的 [法律页面](https://code.claude.com/docs/en/legal-and-compliance) 把登录方式的问题指向 [销售表单](https://www.anthropic.com/contact-sales)）。草稿见 [work/anthropic-email.md](work/anthropic-email.md)，占位处由你填写，以你实际发出的为准。这一版：
- 先讲终端方式，它是默认方式；Agent SDK 只作为可选的聊天视图；
- 写明已经读过法律页面和 Agent SDK 说明；
- 加了一个问题：需要批准的话，怎么申请。

同一天重读法律页面，发现多了一句：这些限制不妨碍终端用户用自己的订阅登录未修改的 Claude Code，包括由某个平台运行 Claude Code 的情况。这基本覆盖了终端方式。Agent SDK 那条没有变：开发者应使用 API key。

**收到回复前**：C3Code 的文档写「请用 Anthropic API key」，不把订阅登录写成功能（M8 计划第 6 节第 1 项）。

## 2. OpenAI（Codex）

依据接入检查 2.2：

- API key 登录官方支持。
- **免费、开源、本地运行**时，Sign in with ChatGPT 看起来可以直接用；**收费或托管**时要先填申请表。
- app-server 自带的登录，商业或托管服务从来不允许。

要做的：许可证定下后，对照 [开源和本地应用](https://developers.openai.com/siwc/token-sharing-open-source) 页面确认适用；收费时填申请表。

## 3. 重新核对条款

- **DeepSeek 开放平台条款**（上次读的是 2026-04-29 生效的版本）：能否在 C3Code 这样的本地工具里用用户自己的 API key；名字的用法（界面写「dsh（DeepSeek）」，不用标志）；数据去向（隐私政策写个人数据存放在中国、可能用于训练）。
- **dsh 自己的使用规则**（`deepseek-harness` 的许可证和 README）。
- **Antigravity 的条款**（v0.5 用）：FAQ 上次写明允许通过 ACP 包装未修改的 agy、不允许在第三方软件里直接用它的 OAuth 凭据；页面没有日期，可能改过。

## 4. 许可证和收费方式

| 选项 | 对第 1、2 项的影响 |
| --- | --- |
| 免费、开源（例如 Apache-2.0 或 MIT） | OpenAI 看起来不用申请；Anthropic 仍要书面确认 |
| 免费、不开源 | OpenAI 可能要按「本地应用」再确认；Anthropic 同上 |
| 收费 | OpenAI 要先申请；Anthropic 可能要求商业条款 |

注意：Claude Agent SDK 不是开源许可证（release-plan 4.4），所以无论选哪种，第 5 项都要问。

## 6. 重新核对的结果（2026-12-08）

2026-12-08 在内置浏览器里重新读了上面引用的官方页面，以及本机安装的 dsh 和 Agent SDK 的许可证。**和 2026-12-01 读到的相比，规则没有变**。下面是和这份清单有关的部分；仍然不是法律意见。

### Anthropic（第 1、5 项）

- [法律和合规](https://code.claude.com/docs/en/legal-and-compliance)：没有变。开发者应使用 API key，不能代表用户使用订阅凭据；但这「不妨碍用户用自己的订阅登录**未修改的** Claude Code」。在产品里运行 Claude Code 时不能去掉或限制任何登录方式，每位用户用自己的凭据、自己付费。名字：可以如实写「运行 Claude Code」，不能把 Claude Code 或 Anthropic 的名字、标志用在自己的产品名、功能名里，也不能暗示 Anthropic 认可或合作。
- [Agent SDK 说明](https://code.claude.com/docs/en/agent-sdk/overview)：没有变。「除非事先批准，不允许第三方开发者在产品里提供 claude.ai 登录或订阅额度，包括用 Agent SDK 做的 agent。」
- [登录说明](https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account)：没有变。「给别人用的产品」应使用 API key 或 linked billing。
- [在 Claude 订阅中使用 Agent SDK](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)（页面日期 2026-10-30）：没有新的更新。登录订阅时 Agent SDK 和 `claude -p` 仍用订阅额度。
- **和 v0.1 的关系**：你在 2026-12-07 决定 v0.1 的 Claude 只用订阅登录（M8-REPORT 第 3 节第 2 项）。只给自己用时，上面的「用户用自己的订阅登录未修改的 Claude Code」覆盖这种做法；**发给别人用**时，Agent SDK 说明和登录说明都要求 API key。所以第 1 项的信仍然是发布前要解决的问题。
- **Agent SDK 的许可证**（本机 0.3.333 的 `LICENSE.md`）：「© Anthropic PBC. All rights reserved」，按上面的法律页面使用。v0.1 从源码运行（决定 E），SDK 由用户自己的 `pnpm install` 从 npm 下载，C3Code 的仓库里没有 SDK 的文件。**打包发布（npm 包、Mac app）时才会一起分发 SDK**，那时第 5 项必须先有答复。

### OpenAI（第 2 项）

- [开源和本地应用](https://developers.openai.com/siwc/token-sharing-open-source)：没有变。开源、本地运行的应用可以请用户同意使用 ChatGPT 订阅；收费或远程托管的应用要先填申请表。
- [App Server](https://learn.chatgpt.com/docs/app-server)：没有变。已经用 app-server 登录的本地或开源应用可以继续用，建议改用 Sign in with ChatGPT；「商业或托管服务从来不允许使用 app-server 登录」。
- 结论不变：免费、开源、本地运行时不用申请；收费时要申请。等第 4 项。

### DeepSeek 和 dsh（第 3 项）

- [开放平台条款](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html)：仍是 2026-04-22 发布、2026-04-29 生效的版本。和 C3Code 有关的几条：
  - 2.2：API key 要保管好，不能放在浏览器或客户端代码里。C3Code 只在 server 里把 key 交给 dsh（发现 7），符合。
  - 5.2、5.3：没有许可不能以任何方式使用「DeepSeek」等商标，不能暗示合作或认可。**界面现在把 dsh 写成「DeepSeek Harness」**（`apps/web/src/text/zh.ts`，这是 dsh 自己的名字），提示里写「内容会发到 DeepSeek」。这些是如实说明，不是品牌用法，但条款写得很宽。**建议**：界面只写「dsh」，说明数据去向时写「DeepSeek」，不用标志、不放在产品名旁边。要不要改由你决定。
  - 8.1：要告诉用户输出是 AI 生成的、可能有错。C3Code 面向开发者，文档可以加一句。
  - 10：适用中国大陆法律。
- dsh 0.2.2-rc.5：MIT 许可证（© 2026 DeepSeek）；ACP 是它正式支持的运行方式（`dsh --profile acp`）。没有别的使用限制。

### Antigravity（第 3 项，v0.5 用）

- [FAQ](https://antigravity.google/docs/faq/)：现在写得更清楚。**允许**通过支持的接口运行未修改的 Antigravity，包括用 ACP 套第三方界面、作为另一个 harness 的工具或子 agent、headless 模式（`agy -p`）。**不允许**在第三方软件里直接用 Antigravity 的权益或凭据（例如 OAuth token），不能修改或绕过它的运行时，不能把它当作原始模型代理，不能多人共用账号。违反时暂停 Antigravity 的使用，不影响 Google 账号。
- [ACP 页面](https://antigravity.google/docs/ide/extensions/acp/)：第三方模型只提供给列出的几个客户端（JetBrains、Android Studio、Zed、Xcode 等），**C3Code 这样的客户端只能用 Gemini 模型**。v0.5 的计划要写进这一点。
