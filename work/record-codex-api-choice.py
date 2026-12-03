"""One-time edits (2026-12-01): record that the first real test uses only Codex's stable API. Do not rerun."""
import pathlib
root = pathlib.Path(__file__).resolve().parents[1]
def edit(name, pairs):
    p = root / name; t = p.read_text()
    for old, new in pairs:
        assert t.count(old) == 1, (name, t.count(old), old[:60])
        t = t.replace(old, new)
    p.write_text(t)
edit("work/m1-collab/REAL-TEST-PLAN.md", [
 ("**限制 Codex 可读的文件只能使用实验接口**；R0 前要决定是否使用，见核对结果第 2 节。",
  "**用户决定首次真实测试只用普通接口**（2026-12-01），不设置 `experimentalApi`。因此不能限制 Codex 可读的文件，见第 3 节。"),
 ("- **Codex**：每个 agent 使用单独的 app-server 和只读权限。关闭命令工具、子 agent、网页搜索、apps、hooks 和 memories，并限制可读文件。命令不继承环境变量。只自动允许 C3Code 的 MCP 工具，其他审批全部拒绝。",
  "- **Codex**：每个 agent 使用单独的 app-server 和只读权限，**只用普通接口**。关闭命令工具、子 agent、网页搜索、apps、hooks 和 memories。命令不继承环境变量。只自动允许 C3Code 的 MCP 工具，其他审批全部拒绝。\n"
  "  - **不能限制 Codex 读取文件**：普通接口的只读设置只禁止写入和联网。所以工作目录必须是空的；一轮中出现命令、改文件、网页搜索、子 agent、`sleep` 等内容，就停止团队。**这只能在发生后停止**，读到的内容可能已经发给 OpenAI。R0 要确认关闭命令工具后，Codex 是否还有读取文件的途径；如果有，就停止测试并询问用户。"),
 ("还要决定：是否使用 Codex 的实验接口来限制可读文件（[核对结果](results/CODEX-SCHEMA-CHECK.md) 第 2 节），以及账号、模型、费用和 API key 的使用方式？",
  "~~是否使用 Codex 的实验接口。~~ **首次测试只用普通接口（2026-12-01）。** 还要决定：账号、模型、费用和 API key 的使用方式？"),
])
edit("work/m1-collab/results/CODEX-SCHEMA-CHECK.md", [
 ("1. **要决定是否使用实验接口。**", "1. **是否使用实验接口：用户已决定首次真实测试只用普通接口（2026-12-01）。**"),
 ("   - **只用普通接口（我建议首次测试这样做）**：", "   - **只用普通接口（已采用）**："),
])
edit("work/m1-collab/results/CLI-FINDINGS.md", [
 ("**限制可读文件也只能使用实验接口**；", "**限制可读文件也只能使用实验接口**，用户已决定首次测试只用普通接口，所以不限制读取；"),
])
print("edited")
