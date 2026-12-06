# C3Code v0.1 的限制

> 草稿（2026-12-06，M8）。M6、M7 完成后按实际行为再核对一遍。依据：[ui-design.md](../ui-design.md) 4.2、4.3、4.3.1，[v0.1-plan.md](../v0.1-plan.md) 第 9 节第 6 项、第 11 节，[M4 报告](../work/m1-collab/results/M4-REPORT.md)。

使用前请读完这一页。这些是 v0.1 **做不到**或**不保证**的事。

## 「已停止」和「已中断」

- **已停止**：你或限制规则停止了团队，C3Code 检查后没有找到仍在运行的进程。
- **已中断**：任务没有完成，C3Code 检查后没有找到仍在运行的进程；不会自动重试。
- 这两种状态都**不保证所有进程都已经退出**：C3Code 只能找到它能识别的进程。agent 启动的、已经脱离的后台程序可能找不到。找到仍在运行的进程、找到不能确定属于谁的进程、或者无法检查时，C3Code 不会继续、合并或保存，会请你处理。

## agent 能读到什么

- **agent 能读到你登录 shell 的全部环境变量，包括其他服务的密钥。** C3Code 不按名字过滤（和 Orca、T3 Code 一样）。不想让某个 agent 读到的变量，可以在设置里对这个 agent 设为空。
- **Codex 能读你电脑上的文件**，不只是项目里的。
- agent 发出的内容（代码、命令输出、你的消息）会发给各自的模型厂商：Claude 到 Anthropic，Codex 到 OpenAI，dsh 到 DeepSeek。

## worktree 不是沙箱

- 每个执行 agent 在 C3Code 建的 worktree 里工作，但 **worktree 不能阻止 agent 读写其他地方**。agent 改文件、运行命令前要你批准（ACP agent 见下）。
- 所有 worktree 共用你仓库的 `.git`：agent 经过你批准的 `git` 命令可以改你的分支或仓库配置，C3Code 只能在合并和保存前发现并告诉你。
- agent 自己运行的 `git` 会照常运行仓库里的 hook 和过滤器。C3Code 自己的 Git 操作不运行它们。
- worktree 里**不运行安装脚本，也不复制 `.env` 这类被忽略的文件**，所以有些项目在 worktree 里不能直接运行或测试。agent 可以请求运行安装命令，由你单独批准。

## ACP agent（dsh）是 `cooperative`

- C3Code 只看得到 dsh **自己发出的**审批请求。没有对应审批的改动，会在合并前列出来，由你确认。
- 只有加载了 C3Code 的插件，dsh 才会在每条命令和写入前请求审批；没有插件时 C3Code 不启动 dsh。
- **dsh 的沙箱不限制网络。**
- C3Code 重启后，dsh **不能接着原来的会话**，只能开新会话。
- v0.1 里 dsh 只能做执行 agent，不能做主 agent 或审阅 agent。

## 费用

- **v0.1 不能限制费用**，只限制 agent 数量（主 agent 之外最多 3 个）、委派层数（1 层）、返工次数（2 次）和每个 agent 的连续工作时间（30 分钟）。
- dsh 按 DeepSeek API 的 token 计费，它不报告费用，C3Code 只能显示 token 数。

## 结果

- 结果始终是「**未验证**」：v0.1 的审阅只是另一个 agent 的意见，C3Code 没有独立运行测试。agent 说「测试通过」时，界面写成「测试 agent 表示已通过」。
- C3Code 只把结果保存到**新的本地分支**，不改你当前的分支和未提交的改动，**不推送**。
