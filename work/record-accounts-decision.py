"""One-time edits (2026-12-01): record the approved accounts, models and cost limits. Do not rerun."""
import pathlib
p = pathlib.Path(__file__).resolve().parents[1] / "work/m1-collab/REAL-TEST-PLAN.md"
t = p.read_text()
pairs = [
 ("# M1 真实 agent 测试计划（等待批准）", "# M1 真实 agent 测试计划"),
 ("**其他内容还没有批准**，所以没有启动 agent", "**账号、模型和费用限额也已按 2.2 和 2.3 确定**（2026-12-01）。**每一步真实测试仍要单独批准**，所以还没有启动 agent"),
 ("### 2.2 账号和 API key\n", "### 2.2 账号和 API key\n\n> **用户已同意这一节的方案（2026-12-01）。** 还没有创建或使用任何 API key。\n"),
 ("### 2.3 模型和费用\n", "### 2.3 模型和费用\n\n> **用户已同意这一节的模型和限额（2026-12-01）。** 开始 R0 前，要再次核对模型名称和官方价格；有变化就先询问用户。\n"),
 ("还要决定：账号、模型、费用和 API key 的使用方式？", "~~账号、模型、费用和 API key。~~ **已按 2.2 和 2.3 确定（2026-12-01）。**"),
]
for old, new in pairs:
    assert t.count(old) == 1, (t.count(old), old[:50])
    t = t.replace(old, new)
p.write_text(t)
print("edited")
