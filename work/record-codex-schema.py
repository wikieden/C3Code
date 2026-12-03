"""One-time edits (2026-12-01): record the Codex schema check. Do not rerun."""
import pathlib
root = pathlib.Path(__file__).resolve().parents[1]
def edit(name, pairs):
    p = root / name; t = p.read_text()
    for old, new in pairs:
        assert t.count(old) == 1, (name, t.count(old), old[:60])
        t = t.replace(old, new)
    p.write_text(t)
edit("work/m1-collab/REAL-TEST-PLAN.md", [
 ("**其他内容还没有批准**，所以没有生成接口文件、启动 agent 或使用 API key。",
  "**Codex 接口文件也已生成并核对**（见 [核对结果](results/CODEX-SCHEMA-CHECK.md)）。**其他内容还没有批准**，所以没有启动 agent 或使用 API key。"),
 ("- Codex 不需要安装 npm 包。获得批准后，用本机的 Codex 0.172.0 在临时文件夹里生成 JSON Schema，**不启动 agent，也不登录**。用它核对消息和参数。",
  "- Codex 不需要安装 npm 包。**已用本机的 Codex 0.172.0 生成接口文件并核对**（2026-12-01，没有启动 agent、登录或联网），见 [核对结果](results/CODEX-SCHEMA-CHECK.md)。**限制 Codex 可读的文件只能使用实验接口**；R0 前要决定是否使用，见核对结果第 2 节。"),
 ("还要决定：是否批准生成 Codex 接口文件，以及账号、模型、费用和 API key 的使用方式？",
  "~~生成 Codex 接口文件。~~ **已完成（2026-12-01）。** 还要决定：是否使用 Codex 的实验接口来限制可读文件（[核对结果](results/CODEX-SCHEMA-CHECK.md) 第 2 节），以及账号、模型、费用和 API key 的使用方式？"),
])
edit("work/m1-collab/results/CLI-FINDINGS.md", [
 ("## 5. 本次没有确认\n",
  "> **接口文件核对（2026-12-01）**：`turn/start`、`turn/steer`、`turn/interrupt` 和清理后台命令需要实验接口的说法都符合。**限制可读文件也只能使用实验接口**；`thread/start` 的 `config` 没有固定结构，接口文件不能确认上面的设置项是否有效。见 [核对结果](CODEX-SCHEMA-CHECK.md)。\n\n## 5. 本次没有确认\n"),
])
p = root / ".gitignore"; t = p.read_text()
add = "\n# Generated from the local Codex CLI. Regenerate with the steps in CODEX-SCHEMA-CHECK.md.\nwork/m1-collab/results/codex-schema-*/\n"
assert "codex-schema" not in t
p.write_text(t.rstrip("\n") + "\n" + add)
print("edited")
