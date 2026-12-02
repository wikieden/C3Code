"""One-time update: record the package checks done before installing. Do not rerun."""
import pathlib
def edit(name, pairs):
    p = pathlib.Path(name); s = p.read_text()
    for old, new in pairs:
        assert s.count(old) == 1, (name, s.count(old), old[:80])
        s = s.replace(old, new)
    p.write_text(s)

edit("work/m1-collab/REAL-TEST-PLAN.md", [
  ("> 2026-12-01。依据见 [接入检查](results/CLI-FINDINGS.md)。**还没有批准，所以没有安装包、生成接口文件、启动 agent 或使用 API key。**",
   "> 2026-12-01。依据见 [接入检查](results/CLI-FINDINGS.md)。**用户已批准安装 2.1 中的 4 个包，但还没有安装**，要等 0.3.333 发布满 24 小时（2026-12-01 14:08，美国东部时间）。**其他内容还没有批准**，所以没有生成接口文件、启动 agent 或使用 API key。"),
  ("### 2.2 账号和 API key\n", """#### 2.1.1 安装前的检查（2026-12-01）

除了 0.3.333 本身，其他包都检查过了。**还没有下载或安装任何包，M1 项目也没有改动。**

- **新增 96 个包**（计划里的 3 个 peer dependency 和它们的全部依赖），没有改变原有的包。0.3.333 没有普通依赖，SDK 自带的 8 个平台的 Claude 程序都已排除，所以安装时**预计只会再增加 SDK 这 1 个包**。完整列表见 `results/11-new-packages.txt`。
- **检查结果**：96 个包都没有安装脚本或停用警告，没有已知漏洞；都有校验值，来自 npm 官方源，发布都超过 24 小时。许可证是 MIT、ISC 和 BSD。解压后约 22.2 MB，不包括 SDK（约 5.3 MB）。M1 原有的 193 个包也没有已知漏洞。**这些检查不能保证包里没有恶意代码。**
- **24 小时限制有效**：现在加入 0.3.333，pnpm 会拒绝，lockfile 也没有变化。
- **检查过的配置**保存在 `results/install-prep`。到时间后，加入 0.3.333 并重新检查。如果新增的包不止 SDK，或有新的风险，就先询问用户。然后安装，并在 Node 26 上运行全部检查。

**我判断错了一次，已经纠正**：`cross-spawn` 两年没有更新，然后在 9 小时内发布了 3 个版本，而且没有构建来源证明。我怀疑它有风险，固定到 T3 和 Orca 使用的 7.0.6。再次检查时发现，**7.0.6 有严重漏洞** [CVE-2026-137199](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)（只影响 Windows）。这几个版本是正常的安全更新：7.1.0 修复了漏洞，7.1.1 继续修复，7.1.2 修复了由此引起的问题。所以取消了固定，使用 7.1.2。

- **近期连续发布只说明要进一步检查，不能证明有风险。** 要先看官方公告和发布说明，再决定。
- **不能因为 T3 或 Orca 使用，就认为一个版本是安全的。** 每次更换或固定版本后，都要重新检查。

### 2.2 账号和 API key
"""),
  ("2. **现在**：是否批准第 2 节的安装、账号、模型、费用和 API key 使用方式？每一步真实测试前还会再询问你。",
   "2. **安装 4 个包已批准**（2026-12-01），等待 0.3.333 满 24 小时。安装后还要决定：是否批准生成 Codex 接口文件，以及账号、模型、费用和 API key 的使用方式？每一步真实测试前还会再询问你。"),
])
p = pathlib.Path("release-plan.md"); s = p.read_text()
o = "2. **固定确切版本**"; assert s.count(o) == 1
s = s.replace(o, "   **选用前也要检查已知漏洞**，因为 T3 或 Orca 使用的版本可能已经不安全。例如，两者都使用的 `cross-spawn` 7.0.6 有严重漏洞（只影响 Windows，2026-12-01 发现）。\n" + o)
o = "真实测试计划使用 **0.3.333**，它对应本机的 Claude Code 2.1.333。按 24 小时规则，最早在 2026-12-01 14:08（美国东部时间）安装，要单独批准。"
assert s.count(o) == 1
s = s.replace(o, "真实测试计划使用 **0.3.333**，它对应本机的 Claude Code 2.1.333。**已批准安装（2026-12-01），但还没有安装**：按 24 小时规则，最早在 2026-12-01 14:08（美国东部时间）。安装前的检查见 [真实测试计划](work/m1-collab/REAL-TEST-PLAN.md) 2.1.1。")
p.write_text(s)
