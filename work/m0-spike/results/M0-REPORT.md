# M0 技术验证报告

> 日期：2026-12-01。代码在 `work/m0-spike/project`，日志在 `work/m0-spike/results`。日志里有本机路径，所以只保存在本机，不加入 Git。
>
> **结论：本机（macOS 27.2.1，arm64）和 GitHub CI（Ubuntu 24.04）的检查全部通过**（[CI 结果](https://github.com/wikieden/C3Code/actions/runs/46595727306)，见第 7 节）。用户已决定 v0.1 不支持 Windows，所以 **M0 已完成（2026-12-01）**，CI 测试的 commit 是 `97800cf`。M1 的进展见 [M1 模拟测试报告](../../m1-collab/results/M1-SIM-REPORT.md)。

## 1. 通过条件

| 条件 | 本机结果 | 说明 |
| --- | --- | --- |
| ① 流程和 MCP 工具能用未打补丁的 Effect 运行 | **通过** | 网页和 MCP 的写入走同一条路径，都会实时显示在网页上。用构建后的版本在浏览器里测过 4.1.5 和 4.1.7；开发版页面只测过 4.1.5。没有测试 Windows，因为 v0.1 不支持 |
| ② 类型检查 | **通过** | `effect-tsgo tsc` 和普通 `tsc` 都能通过正确的代码。故意写错的代码只有 `effect-tsgo` 能查出来（`floatingEffect`） |
| ③ 全新安装后，测试、代码检查和构建 | **通过** | 在没有 `node_modules` 的副本里按 lockfile 安装。pnpm 的共享缓存里已有下载过的包，所以没有测试空缓存的情况。CI 没有使用缓存，已经补上这一项：89 个包全部重新下载 |
| ④ Node 版本和 SQLite | **通过，有限制** | 开发、测试、构建和 server 都使用 `v26.13.1`。事务、进程崩溃恢复和备份测试通过。**没有测试断电；备份期间不能写入**，见第 4 节 |
| ⑤ 记录版本和结果，并在 CI 上运行两个 Node 版本 | **通过** | 版本和结果已记录。两个 Node 版本在本机和 GitHub CI 上都通过 |

## 2. 测试组合

每个组合都在单独的副本里安装，并运行 8 项检查：版本、`effect-tsgo`、普通 `tsc`、故意写错的代码、Oxlint、Oxfmt、Vitest 和构建。每个组合还启动了构建后的 server，并通过 MCP 写入一条数据。

| Node | Effect 4.1.5 | Effect 4.1.7 |
| --- | --- | --- |
| **26.13.1** | 通过，22 个测试（日志 `10-*`） | 通过，22 个测试（日志 `14-*`） |
| **24.22.3** | 通过，22 个测试（日志 `12-*`） | 通过，22 个测试（日志 `15-*`） |

- **选用 Effect 4.1.7**：全部检查通过，符合 `release-plan.md` 4.3 的规则。主项目已经升级，并重新运行了全部检查（日志 `18-*`）。在 4.1.7 上又把 16 个 server 测试连续运行了 10 次，全部通过；这一步没有单独保存日志。
- 从 4.1.5 升级到 4.1.7，lockfile 里只有 5 个 Effect 包变化，没有新增依赖。
- 在两个 Node 版本上，`node:sqlite` 使用的 SQLite 都是 3.54.1。
- 四个副本已经删除，日志保留，四份 lockfile 保存在 `lockfiles/`。

## 3. 版本和安装

- **和 4.2 的表一致**：Node 26.13.1、pnpm 12.16.1、TypeScript 7.0.2、`@effect/tsgo` 0.74.1、Oxlint 1.95.0、Oxfmt 0.79.0、Vite 8.3.6、Vitest 5.1.1、`@vitejs/plugin-react` 6.1.2、React 和 React DOM 19.3.0、`@types/node` 24.12.4。
- **打包工具选用 `tsdown` 0.23.7**：构建后的 server 能在两个 Node 版本上运行。`noExternal` 已弃用，改用 `deps.alwaysBundle`。npm 包没有打包进去，所以还没有验证怎样发布给用户。
- **新增的 peer dependency**：`redis` 6.2.1（`@effect/platform-node` 要求）和 `scheduler` 0.28.0（`@effect/atom-react` 要求），版本和 T3 的 lockfile 相同。M0 的代码没有直接使用它们。
- **用户另外同意的类型包**：`@types/react` 和 `@types/react-dom` 19.3.0，以及它们带来的 `csstype` 3.2.4。
- 没有安装 `oxlint-tsgolint`，所以 **Oxlint 没有运行需要类型信息的规则**。
- **安全设置**：lockfile 里有 201 个 npm 包，在这台 Mac 上安装了其中适用的部分。每次解析后都检查过：所有包都有校验值、发布超过 24 小时。只有 `fsevents` 带安装脚本，脚本没有运行。用空的 npm 配置安装，没有使用 `~/.npmrc` 里的 token。
- `tsdown` 附带需要批准的「agent skills」，没有批准，构建也不需要。
- pnpm 的共享缓存是 `~/Library/pnpm/store/v11`。nvm 默认版本没有变，仍是 24.16.0。

## 4. 影响 v0.1 的发现

1. **拒绝未知字段不需要补丁，但每个入口都要单独设置。** RPC 用 `.annotate(Rpc.ParseOptions, { onExcessProperty: "error" })`，MCP 工具用 `.annotate(Tool.Strict, true)`。schema 注解不能改变解析选项，漏掉设置就会悄悄删除未知字段。v0.1 要有测试，确保每个命令都设置了。
2. **带类型的 RPC 客户端会在发送前删除 schema 里没有的字段。** 所以测试 server 时必须直接发送原始消息。这也说明，发送新字段前确认对方支持的规则仍然需要。
3. **重新连接不会恢复已经中断的订阅。** 第一版页面在 server 重启后显示「Live updates stopped」，不会自动恢复。改为从最后收到的序号重新订阅后（`packages/contracts/src/resume.ts`），没有遗漏或重复。已有自动测试；去掉这段逻辑，测试就会失败。
4. **只加载一次的数据也要在重连后重新获取。** server 重启后，测试页面仍显示旧的进程号，M0 没有修复。v0.1 重连时要一起刷新快照，否则可能显示过时的 agent 状态。
5. **备份期间不能写入。** Effect 的 SQLite 客户端只有一个连接，备份时会一直占用。205 MB 的数据库备份用时 228–276 毫秒，4 次测试期间都没有写入成功（日志 `17-backup-probe.log`）。备份内容是一致的，等待的写入随后会成功。v0.1 可以在空闲时备份，也可以用单独的连接备份，后一种还没有测试。
6. **SQLite 调用会阻塞 Node 的事件循环。** `node:sqlite` 的查询是同步的。T3 因此让读写在 worker 线程里运行。v0.1 先用简单的客户端，并测量延迟，变慢时再考虑 worker。
7. **测试只证明进程崩溃时不会丢数据，没有测试断电。** 使用 WAL 和 `synchronous = NORMAL` 时，断电可能丢失最近提交的数据。v0.1 需要决定，计划批准、操作审批和合并这些记录是否改用 `FULL`。
8. **建议使用官方的 `@effect/sql-sqlite-node`。** 它基于 `node:sqlite`，没有原生模块。M0 复制了 4.1.5 的源码来测试（MIT 许可证，见 `apps/server/src/sqlite/LICENSE-effect`），除了文件开头的说明，代码没有改动。在 Effect 4.1.7 下测试的也是这份 4.1.5 源码，**没有测试 4.1.7 的 npm 包**。安装它要先征得用户同意，然后重新运行 SQLite 测试。

## 5. 解码规则（方案 3.2）

| 规则 | 结果 |
| --- | --- |
| 1. 严格解码命令 | 通过，包括嵌套字段、RPC 原始消息和 MCP |
| 2. 先保存脱敏后的原文 | **没有测试**，M0 没有 agent 消息 |
| 3. 保留未知字段 | 通过，包括嵌套对象，重新编码后内容不变 |
| 4. 不用 `ForwardCompatibleUnion` 保存证据 | M0 没有使用它，不需要测试 |
| 5. 遇到未知事件就停止 | 重建投影时通过。verifier 和 MergeGate 还不存在 |
| 6. 导出 JSON Schema | 能导出，测试只检查了两个字段名。没有在 CI 里检查变化 |

## 6. 没有测试的内容

- Windows（v0.1 不支持）。Linux 只在 CI 上运行了自动检查，没有做浏览器测试。
- outbox 的执行。M0 只测试了 outbox 和其他数据在同一个事务里写入。
- 登录和 v0.1 的本机安全要求。M0 没有登录，**只能在本机测试时使用，不能公开，也不能直接用于 v0.1**。server 和网页都只监听 `127.0.0.1`。MCP 会拒绝其他网站的请求（返回 403），但**没有检查 RPC WebSocket 的 Origin**。
- 真实的 Claude 或 Codex，以及真实的 MCP 客户端。MCP 只测试了 2025-06-18 版协议，用的是自己写的简单客户端。
- 大量数据、长时间运行和多个客户端同时连接时的性能。

## 7. CI

**首次运行（2026-12-01）：两个 Node 版本都通过**，commit 是 `97800cf`，见 [CI 结果](https://github.com/wikieden/C3Code/actions/runs/46595727306)。完整日志只保存在本机（`20-*`）。

| | Node 26.13.1 | Node 24.22.3 |
| --- | --- | --- |
| 固定版本的 pnpm 和首次安装 | 通过，下载 89 个包，没有使用缓存 | 通过，下载 89 个包，没有使用缓存 |
| `pnpm check` | 8 项检查都通过，22 个测试，没有跳过 | 8 项检查都通过，22 个测试，没有跳过 |
| `pnpm smoke` | 通过 | 通过 |

- 代码在私有仓库 `wikieden/C3Code`。日志确认 job 的权限只有读取代码和仓库基本信息。
- **误报**：故意写错的代码让两个通过的 job 都显示了一条红色错误。原因是 `setup-node` 会把没有缩进的 TypeScript 错误标成失败。现在只在检查通过时缩进这条预期的错误，其他错误仍会标出。**这个修改还没有在 GitHub 上运行。**

文件是 `.github/workflows/ci.yml`。推送到 `main`、提交 PR 或手动启动时，它会在 Ubuntu 24.04 上分别测试 Node 26.13.1 和 24.22.3。

- **安全**：job 只有读取代码的权限，不使用仓库 secrets，也不发布任何内容。只使用 GitHub 官方的 `actions/checkout` v6.1.0 和 `actions/setup-node` v6.5.0，都固定到具体的 commit，并和官方标签核对过。
- **pnpm**：通过 Corepack 启动。`package.json` 固定了 pnpm 12.16.1 和它的 sha512，和 npm 公布的值一致。Corepack 不运行安装脚本，pnpm 第一次运行时会下载并校验自己的程序。官方 Node 26 默认不包含 Corepack，所以先用 Node 24.22.3 启动 Corepack；测试用的 Node 仍由 pnpm 按 lockfile 下载。
- **两个 lockfile**：pnpm 会把 Node 版本写进 lockfile，所以 Node 24 使用 `ci/pnpm-lock.node24.yaml`。除了 Node，两个文件只要有其他差别，`ci/select-node.mjs` 就会报错。**更新依赖时，两个 lockfile 要一起更新。**
- **检查内容**：和本机一样运行 `pnpm check`，再用 `pnpm smoke` 启动构建后的 server，并通过 MCP 写入一条数据。

**本机测试（2026-12-01）**：只复制 Git 会包含的文件，再运行 workflow 里的命令，两个 Node 版本都通过（日志 `19-*`，脚本 `simulate-ci.rb`）。除了 Node 外 lockfile 还有其他差别、Node 版本不对或有测试失败时，检查都会报错。

本机没有测试的 Linux、从空缓存安装、`corepack enable pnpm`，以及 GitHub 上的权限和运行环境，都已经在首次 CI 运行中通过。

## 8. 重新运行

在已安装依赖的 `work/m0-spike/project` 里运行 `pnpm check`。它会运行全部 8 项检查，但不包括安装、浏览器测试和备份测量。

从 lockfile 重新安装并运行全部检查，日志以 `rerun` 开头。在 C3Code 文件夹里运行：

```bash
work/m0-spike/results/run-checks.sh "$PWD/work/m0-spike/project" "$PWD/work/m0-spike/results/rerun"
```

如果要测试 Node 24，先复制项目，在副本里运行 `node ci/select-node.mjs 24.22.3`，再设置 `M0_EXPECT_NODE=v24.22.3` 后安装并运行检查。这个命令会修改 `package.json` 和 `pnpm-lock.yaml`，不要在主项目里运行。

浏览器测试使用 `.claude/launch.json` 里的三个启动项。先构建项目，再启动 `m0-server-built`，然后启动 `m0-web-built`（端口 5318）或 `m0-web-dev`（端口 5317）。
