"""One-time update: record the local repo and the CI draft. Do not rerun."""
import pathlib
def edit(name, pairs):
    p = pathlib.Path(name); s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, (name, s.count(old), old[:70])
        s = s.replace(old, new)
    p.write_text(s)

edit("work/m0-spike/results/M0-REPORT.md", [
  ("> 日期：2026-12-01。代码在 `work/m0-spike/project`，日志在 `work/m0-spike/results`。",
   "> 日期：2026-12-01。代码在 `work/m0-spike/project`，日志在 `work/m0-spike/results`。日志里有本机路径，所以只保存在本机，不加入 Git。"),
  ("CI 还没有运行，因为项目还没有 Git 仓库。", "本地 Git 仓库和 CI workflow 已经准备好，但还没有提交或推送，**CI 还没有在 GitHub 上运行**（见第 7 节）。"),
  ("所以没有测试空缓存的情况 |", "所以没有测试空缓存的情况。CI 不使用共享缓存，运行后才能补上这一项 |"),
  ("两个 Node 版本都在本机通过。**CI 没有运行** |", "两个 Node 版本都在本机通过。workflow 里的命令也在本机通过，**但还没有在 GitHub 上运行** |"),
  ("## 7. 重新运行\n", """## 7. CI（草稿，还没有在 GitHub 上运行）

文件是 `.github/workflows/ci.yml`。推送到 `main`、提交 PR 或手动启动时，它会在 Ubuntu 24.04 上分别测试 Node 26.13.1 和 24.22.3。

- **安全**：job 只有读取代码的权限，不使用仓库 secrets，也不发布任何内容。只使用 GitHub 官方的 `actions/checkout` v6.1.0 和 `actions/setup-node` v6.5.0，都固定到具体的 commit，并和官方标签核对过。
- **pnpm**：通过 Corepack 启动。`package.json` 固定了 pnpm 12.16.1 和它的 sha512，和 npm 公布的值一致。Corepack 不运行安装脚本，pnpm 第一次运行时会下载并校验自己的程序。官方 Node 26 默认不包含 Corepack，所以先用 Node 24.22.3 启动 Corepack；测试用的 Node 仍由 pnpm 按 lockfile 下载。
- **两个 lockfile**：pnpm 会把 Node 版本写进 lockfile，所以 Node 24 使用 `ci/pnpm-lock.node24.yaml`。除了 Node，两个文件只要有其他差别，`ci/select-node.mjs` 就会报错。**更新依赖时，两个 lockfile 要一起更新。**
- **检查内容**：和本机一样运行 `pnpm check`，再用 `pnpm smoke` 启动构建后的 server，并通过 MCP 写入一条数据。

**本机测试（2026-12-01）**：只复制 Git 会包含的文件，再运行 workflow 里的命令，两个 Node 版本都通过（日志 `19-*`，脚本 `simulate-ci.rb`）。除了 Node 外 lockfile 还有其他差别、Node 版本不对或有测试失败时，检查都会报错。

**本机没有测试**：Linux、从空缓存安装、`corepack enable pnpm`（会修改这台电脑默认 Node 的 pnpm 命令），以及 GitHub 上的权限和运行环境。

## 8. 重新运行
"""),
  ("如果要测试 Node 24，复制项目，把 `package.json` 里的 Node 版本改成 24.22.3，重新生成并检查 lockfile，再设置 `M0_EXPECT_NODE=v24.22.3` 后运行检查。",
   "如果要测试 Node 24，先复制项目，在副本里运行 `node ci/select-node.mjs 24.22.3`，再设置 `M0_EXPECT_NODE=v24.22.3` 后安装并运行检查。这个命令会修改 `package.json` 和 `pnpm-lock.yaml`，不要在主项目里运行。"),
])
edit("release-plan.md", [
  ("还要在 CI 上运行；如果要支持 Windows", "CI workflow 已经写好，但还没有在 GitHub 上运行；如果要支持 Windows"),
  ("- **还没有通过的检查**：CI 还没有运行；", "- **还没有通过的检查**：CI 还没有在 GitHub 上运行。本地 Git 仓库和 `.github/workflows/ci.yml` 已经准备好，里面的命令在本机的两个 Node 版本上都通过（除了会修改这台电脑 pnpm 命令的 `corepack enable pnpm`），但还没有提交或推送。"),
])
