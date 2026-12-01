from pathlib import Path
p = Path("c3code-approach.md")
s = p.read_text(encoding="utf-8")
def rep(old, new):
    global s
    assert s.count(old) == 1, (s.count(old), old[:70])
    s = s.replace(old, new)

rep("| MCP 工具 | `effect/ai` 的 `Tool`、`Toolkit` 和 `McpSchema` | 相同；工具不用 Zod 定义 |",
    "| MCP 工具 | `effect/ai` 的 `Tool`、`Toolkit` 和 `McpSchema`，**并给 Effect 打了补丁** | 用未打补丁的 Effect 定义基础工具，不用 Zod；早期不做 MCP Events。T3 的其他 MCP 功能能否不靠补丁运行，**还没有验证** |")

rep("T3 快照用 4.1.5，npm 最新版是 4.1.7（2026-11-30 查询），搭建项目时再选定。",
    "T3 快照用 4.1.5，npm 最新版是 4.1.7（2026-11-30 查询），在 M0 选定。\n"
    "- **从未打补丁的 Effect 开始**：T3 的 4.1.5 带有补丁 [事实]。`effect` 的补丁有 4,140 行（大部分是编译产物），加入了 MCP Events 扩展（SEP-3415），改动包括 webhook 和部分客户端的兼容处理；`@effect/platform-node-shared` 的补丁让 T3 能在 worker 线程里启动 Windows 进程；`@effect/vitest` 也有补丁，原因还没有查明。C3Code 只有在 M0 证明确实需要时才加补丁，并记录原因和移除条件。")

rep("- **尚未决定**：是否也采用 T3 的 Vite+ 和 `effect-tsgo`。",
"""
**工具链（已定，2026-11-30）**

分别安装各个工具，不用 Vite+。Orca 也使用 pnpm、Vite、Vitest、Oxlint、Oxfmt 和 TypeScript 7 [事实]。

| 用途 | 选择 |
| --- | --- |
| 包管理和任务 | pnpm workspace；包的数量还少，先不加 Turborepo |
| Web 开发和构建 | Vite |
| 测试 | Vitest |
| 代码检查和格式化 | Oxlint、Oxfmt |
| 类型检查 | `effect-tsgo tsc`，基于稳定版 TypeScript；CI 再运行一次普通的 `tsc --noEmit` 作为对照 |

- **不用 `tsrs` 做类型检查**：T3 运行的是 `effect-tsgo tsrs`。npm 上最新的 `tsrs` 和 `effect-tsgo` 支持的所有 `tsrs` 版本都是 beta；Vite+ 1.8.0 也固定使用 `tsrs` beta（2026-11-30 查询）[事实]。
- **不用 `effect-tsgo patch`**：直接运行 `effect-tsgo tsc`，不修改 `node_modules`。需要 Effect 的 lint 规则时，用 `effect-tsgo oxlint --type-aware` 运行 Oxlint。
- **M0 的起始版本**：TypeScript 7.0.2、`@effect/tsgo` 0.74.1、Oxlint 1.95.0；如果 Oxlint 需要类型信息，再加 `oxlint-tsgolint` 7.0.2009。这些版本都在 `effect-tsgo` 0.74.1 的支持列表里。npm 最新的 Oxlint 1.96.0 **不在列表里**，先不要升级。
- **版本管理**：所有工具固定确切版本，并提交 lockfile。上面这组工具一起升级，升级前先核对支持列表。其他工具的版本在 M0 选定。
- **服务端和 CLI 的打包工具尚未决定**，在 M0 验证生产构建时选定。""")

rep("| **M1 本地闭环** |",
"""| **M0 技术验证** | 用未打补丁的 Effect 做一条最小流程：Web 请求 → Effect RPC → 写入 SQLite → 实时更新界面；再加一个基础 MCP 工具。同时选定 Effect 和其他工具的版本，以及打包工具 | ① 流程和 MCP 工具都能运行；如果要支持 Windows，也要在 Windows 上通过。② `effect-tsgo tsc` 和普通 `tsc` 都能通过正确的代码，并且 `effect-tsgo` 能查出故意加入的 Effect 错误。③ 全新安装后，Vitest、代码检查和生产构建都能通过。④ 记录选定的版本和结果。**全部通过后才开始 M1**。如果是工具链的问题，就试 Vite+；如果是未打补丁的 Effect 的问题，就重新评估如何使用 Effect |
| **M1 本地闭环** |""")

rep("设计见 3.2。是否采用 Vite+ 和 `effect-tsgo` 还没有决定。",
    "设计见 3.2。**工具链也已确定（2026-11-30）**：分别安装 pnpm、Vite、Vitest、Oxlint 和 Oxfmt，用 `effect-tsgo` 配合稳定版 TypeScript 做类型检查，不用 Vite+。这套方案还没有测试，要先通过 M0。")
p.write_text(s, encoding="utf-8")
print("updated")
