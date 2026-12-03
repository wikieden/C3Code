"""One-time update: v0.1 does not support Windows, so M0 is complete. Do not rerun."""
import pathlib, re
def edit(name, pairs):
    p = pathlib.Path(name); s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, (name, s.count(old), old[:70])
        s = s.replace(old, new)
    p.write_text(s)

edit("release-plan.md", [
  ("**M0 已通过本机和 GitHub CI 的检查**。是否支持 Windows 还没有决定：如果不支持，M0 就完全通过；如果支持，还要在 Windows 上通过。",
   "**M0 已完成（2026-12-01）**：本机和 GitHub CI 的检查都通过，v0.1 不支持 Windows。"),
  ("v0.1 最低支持的 Node 版本、是否支持 Windows，以及", "v0.1 最低支持的 Node 版本，以及"),
  ("- **还没有决定的平台**：Windows。如果要支持，M0 还要在 Windows 上通过。",
   "- **Windows**：v0.1 不支持（2026-12-01 决定），所以 M0 不需要在 Windows 上通过。以后的版本是否支持还没有决定；如果要支持，要先在 Windows 上重新运行 M0 的检查，并单独设计和测试怎样停止进程、确认进程已经退出。"),
  ("| v0.0**（不发布） | M0 |".replace("| v0.0", "| **v0.0"), "| **v0.0**（不发布，**已完成**） | M0 |"),
  ("| 8 | 按 4.3 的规则选用 Effect 4.1.7，服务端打包使用 `tsdown` 0.23.7 | 根据 M0 的本机结果确定，2026-12-01 |",
   "| 8 | 按 4.3 的规则选用 Effect 4.1.7，服务端打包使用 `tsdown` 0.23.7 | 根据 M0 的本机结果确定，2026-12-01 |\n| 9 | v0.1 不支持 Windows；以后的版本再决定。M0 因此完成 | 已决定，2026-12-01 |"),
])
edit("c3code-approach.md", [
  ("**M0 已通过本机和 GitHub CI 的检查；是否支持 Windows 还没有决定**", "**M0 已完成（2026-12-01）；v0.1 不支持 Windows**"),
])
p = pathlib.Path("c3code-approach.md"); L = p.read_text().split("\n")
i = [n for n, l in enumerate(L) if l.startswith("| **M0 技术验证** |")]; assert len(i) == 1
assert L[i[0]].count("如果要支持 Windows，也要在 Windows 上通过") == 1
L[i[0]] = L[i[0]].replace("| **M0 技术验证** |", "| **M0 技术验证（已完成，2026-12-01）** |").replace(
  "如果要支持 Windows，也要在 Windows 上通过", "v0.1 不支持 Windows，所以不要求在 Windows 上通过")
j = [n for n, l in enumerate(L) if l.startswith("9. **v0.1 范围已采用")]; assert len(j) == 1
L.insert(j[0] + 1, "10. **v0.1 不支持 Windows（2026-12-01 决定）**：v0.1 要确认 agent 的进程已经退出，才能显示「已停止」，而 Windows 管理进程的方式不同，需要单独设计和测试。以后的版本是否支持还没有决定。M0 的其他条件都已通过，所以 **M0 已完成**。")
p.write_text("\n".join(L))

edit("work/m0-spike/results/M0-REPORT.md", [
  ("**是否支持 Windows 还没有决定**：如果不支持，M0 就完全通过；如果支持，还要在 Windows 上通过。决定之前不开始 M1。",
   "用户已决定 v0.1 不支持 Windows，所以 **M0 已完成（2026-12-01）**，CI 测试的 commit 是 `97800cf`。M1 还没有开始。"),
  ("**Windows 没有测试** |", "没有测试 Windows，因为 v0.1 不支持 |"),
  ("- Windows。Linux 只在 CI 上", "- Windows（v0.1 不支持）。Linux 只在 CI 上"),
])
p = pathlib.Path(".github/workflows/ci.yml"); s = p.read_text()
o = "# M0 checks. M0 cannot fully pass until this workflow passes on both Node versions.\n# Windows will be added if we decide to support it.\n"
assert s.count(o) == 1
p.write_text(s.replace(o, "# Runs the M0 checks on both tested Node versions.\n# v0.1 does not support Windows, so it is not tested here.\n"))
