# M8 第 6 节：只有你能做的事（草稿）

> 日期：2026-12-06。对应 [M8-PLAN.md](M8-PLAN.md) 第 6 节。这里是 C3Code 准备的问题和信件草稿，**由你决定是否、何时、向谁发出**；C3Code 不会代你发送。
> 依据：[接入检查](work/m1-collab/results/CLI-FINDINGS.md) 第 2 节（2026-12-01 读的官方文档），[ACP 接入检查](work/m1-collab/results/ACP-FINDINGS.md) 2.6，[release-plan.md](release-plan.md) 4.4。**文档可能已经改过，发出前请再看一遍链接里的原文。**
> 不是法律意见。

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
> I am building C3Code, a local application that coordinates several coding agents (Claude Code, Codex, and others) on the user's own machine. It runs entirely on the user's computer; there is no hosted service. [License and pricing: fill in after decision 4.]
>
> C3Code uses the Claude Agent SDK to start the Claude Code program that the user has installed and signed in to themselves. C3Code does not collect, store or forward Claude.ai credentials, and does not modify Claude Code.
>
> We would like written confirmation on these points before our first release:
>
> 1. Is it permitted for C3Code to drive, through the Agent SDK, a Claude Code installation that the user signed in to with their own Claude subscription? Or must C3Code require an API key (or linked billing)?
> 2. If C3Code supports only API keys, does that conflict with the requirement not to remove or restrict Claude Code's sign-in methods when running Claude Code inside a product?
> 3. May we distribute the Claude Agent SDK package together with C3Code (for example as an npm dependency installed with our app), or should users install it themselves?
> 4. Is there anything else we must show users or agree to (for example the commercial terms) for this setup?
>
> Thank you.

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
