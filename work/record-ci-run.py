"""One-time update: record the first GitHub CI run. Do not rerun."""
import pathlib
RUN = "https://github.com/wikieden/C3Code/actions/runs/46595727306"
def edit(name, pairs):
    p = pathlib.Path(name); s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, (name, s.count(old), old[:70])
        s = s.replace(old, new)
    p.write_text(s)

edit("work/m0-spike/project/scripts/check-effect-mistake.ts", [
  ('''console.log(`plain tsc: exit ${plain.status}${plain.out ? `\\n${plain.out}` : ""}`)
console.log(`effect-tsgo tsc: exit ${effect.status}\\n${effect.out}`)

const ok = plain.status === 0 && effect.status !== 0 && effect.out.includes("floatingEffect")
''', '''const ok = plain.status === 0 && effect.status !== 0 && effect.out.includes("floatingEffect")

// GitHub marks unindented TypeScript errors as failures, even when the job passes.
// Indent the expected error, but leave unexpected output unchanged so it is still marked.
const show = (out: string) => (ok ? out.replace(/^/gm, "  ") : out)
console.log(`plain tsc: exit ${plain.status}${plain.out ? `\\n${show(plain.out)}` : ""}`)
console.log(`effect-tsgo tsc: exit ${effect.status}\\n${show(effect.out)}`)

'''),
])
edit("work/m0-spike/results/M0-REPORT.md", [
  ("> **结论：本机（macOS 27.2.1，arm64）的检查全部通过，但 M0 还没有完全通过。** 本地 Git 仓库和 CI workflow 已经准备好，但还没有提交或推送，**CI 还没有在 GitHub 上运行**（见第 7 节）。如果要支持 Windows，也要在 Windows 上通过。在这之前不开始 M1。",
   f"> **结论：本机（macOS 27.2.1，arm64）和 GitHub CI（Ubuntu 24.04）的检查全部通过**（[CI 结果]({RUN})，见第 7 节）。**是否支持 Windows 还没有决定**：如果不支持，M0 就完全通过；如果支持，还要在 Windows 上通过。决定之前不开始 M1。"),
  ("CI 不使用共享缓存，运行后才能补上这一项 |", "CI 没有使用缓存，已经补上这一项：89 个包全部重新下载 |"),
  ("| ⑤ 记录版本和结果，并在 CI 上运行两个 Node 版本 | **部分完成** | 版本和结果已记录，两个 Node 版本都在本机通过。workflow 里的命令也在本机通过，**但还没有在 GitHub 上运行** |",
   "| ⑤ 记录版本和结果，并在 CI 上运行两个 Node 版本 | **通过** | 版本和结果已记录。两个 Node 版本在本机和 GitHub CI 上都通过 |"),
  ("- CI、Linux 和 Windows。", "- Windows。Linux 只在 CI 上运行了自动检查，没有做浏览器测试。"),
  ("## 7. CI（草稿，还没有在 GitHub 上运行）\n", f"""## 7. CI

**首次运行（2026-12-01）：两个 Node 版本都通过**，commit 是 `97800cf`，见 [CI 结果]({RUN})。完整日志只保存在本机（`20-*`）。

| | Node 26.13.1 | Node 24.22.3 |
| --- | --- | --- |
| 固定版本的 pnpm 和首次安装 | 通过，下载 89 个包，没有使用缓存 | 通过，下载 89 个包，没有使用缓存 |
| `pnpm check` | 8 项检查都通过，22 个测试，没有跳过 | 8 项检查都通过，22 个测试，没有跳过 |
| `pnpm smoke` | 通过 | 通过 |

- 代码在私有仓库 `wikieden/C3Code`。日志确认 job 的权限只有读取代码和仓库基本信息。
- **误报**：故意写错的代码让两个通过的 job 都显示了一条红色错误。原因是 `setup-node` 会把没有缩进的 TypeScript 错误标成失败。现在只在检查通过时缩进这条预期的错误，其他错误仍会标出。**这个修改还没有在 GitHub 上运行。**
"""),
  ("**本机没有测试**：Linux、从空缓存安装、`corepack enable pnpm`（会修改这台电脑默认 Node 的 pnpm 命令），以及 GitHub 上的权限和运行环境。",
   "本机没有测试的 Linux、从空缓存安装、`corepack enable pnpm`，以及 GitHub 上的权限和运行环境，都已经在首次 CI 运行中通过。"),
])
edit("release-plan.md", [
  ("**M0 已通过本机检查，但还没有完全通过**：CI workflow 已经写好，但还没有在 GitHub 上运行；如果要支持 Windows，也要在 Windows 上通过。",
   "**M0 已通过本机和 GitHub CI 的检查**。是否支持 Windows 还没有决定：如果不支持，M0 就完全通过；如果支持，还要在 Windows 上通过。"),
  ("#### 4.2.2 M0 的结果（2026-12-01）\n", f"#### 4.2.2 M0 的结果（2026-12-01）\n\n- **GitHub CI**：Ubuntu 24.04 上的 Node 26.13.1 和 24.22.3 都通过，使用 Effect 4.1.7，见 [首次 CI 结果]({RUN})。"),
])
p = pathlib.Path("release-plan.md"); L = p.read_text().split("\n")
i = [n for n, l in enumerate(L) if l.startswith("- **还没有通过的检查**：")]; assert len(i) == 1
L[i[0]] = "- **还没有决定的平台**：Windows。如果要支持，M0 还要在 Windows 上通过。"
t = "\n".join(L).replace(f"见 [首次 CI 结果]({RUN})。\n\n- **本机检查**", f"见 [首次 CI 结果]({RUN})。\n- **本机检查**"); p.write_text(t)
edit("c3code-approach.md", [
  ("**M0 已通过本机检查，还没有在 CI 上运行**", "**M0 已通过本机和 GitHub CI 的检查；是否支持 Windows 还没有决定**"),
  ("这套方案已在 M0 中通过本机检查，还没有在 CI 上运行。", "这套方案已在 M0 中通过本机和 GitHub CI 的检查。"),
])
