from pathlib import Path

def apply(path, pairs):
    p = Path(path)
    s = p.read_text(encoding="utf-8")
    for old, new in pairs:
        assert s.count(old) == 1, f"{path}: expected 1 match, got {s.count(old)} for: {old[:60]}"
        s = s.replace(old, new)
    p.write_text(s, encoding="utf-8")
    print("updated", path, len(pairs))

design = """- **线上数据预算从第一天写进测试**：快照不带原始工具输出，命令输出走单独的通道，按需订阅。

#### 技术方案：参考 T3，使用 Effect（已定，2026-11-30）

参考 T3 的技术选型和架构骨架，**不 fork，也不照搬它的全部功能**。T3 的做法来自快照 `c959fac` [事实]，C3Code 的做法是设计决定 [判断]。

| 部分 | T3 的做法 | C3Code 的做法 |
| --- | --- | --- |
| 服务端 | Effect 服务和 Layer，传输层只做转换 | 相同；能力写成服务方法，供 RPC、MCP 和 CLI 共用 |
| 契约 | `packages/contracts` 只依赖 `effect`，用 Effect Schema | 相同；Effect Schema 是线上契约的唯一来源 |
| 通信 | Effect RPC over WebSocket，JSON 序列化 | 相同；命令输出走单独的通道 |
| 存储 | `effect/sql` 加基于 `node:sqlite` 的客户端 | 相同；事件、投影、回执和 outbox 在同一个事务里提交 |
| 客户端状态 | `client-runtime` 加 Effect Atom | 相同；M1 只做 Web 需要的部分 |
| MCP 工具 | `effect/ai` 的 `Tool`、`Toolkit` 和 `McpSchema` | 相同；工具不用 Zod 定义 |
| Codex / ACP | 自己的 Effect 客户端（`effect-codex-app-server`、`effect-acp`），含生成的 schema | Codex 在 M1，ACP 在 M4；届时评估复用 T3 的 MIT 代码（保留版权声明） |
| Claude | Claude Agent SDK 封装在适配器里 | 相同；Promise 和异步流只留在适配器边界 |

- **Zod 只作为 SDK 的依赖**：Claude Agent SDK 的 peer dependency 要求 `zod ^4`。T3 的 `apps/server` 也声明了 Zod，但源码里没有导入它。C3Code 同样安装它来满足依赖，自己的代码不导入 Zod，契约只用 Effect Schema。
- **决策函数仍是普通的 TypeScript 纯函数**：输入当前状态和命令，输出事件和 outbox 意图。它不做 I/O，也不依赖 Effect 服务，可以单独测试。时间和 ID 由外部传入。
- **统一版本**：`effect` 和所有 `@effect/*` 包固定为同一个确切版本，一起升级。T3 快照用 4.1.5，npm 最新版是 4.1.7（2026-11-30 查询），搭建项目时再选定。
- **降低学习成本**：参考 T3，在本地保留一份版本一致、只读的 Effect 源码和 `LLMS.md`，供开发者和 agent 查阅。写一页简短的 Effect 约定，范围限于服务、错误、资源释放和运行边界。早期不照搬 T3 的整套自定义 lint 规则。
- **尚未决定**：是否也采用 T3 的 Vite+ 和 `effect-tsgo`。

**契约解码规则**

Effect Schema 默认会**删除未知字段**。在 T3 使用的 4.1.5 里，`onExcessProperty` 只有 `ignore` 和 `error` 两个选项，没有「保留」。所以要按数据用途分别处理：

1. **命令和 TaskContract 严格解码**：使用 `onExcessProperty: "error"`，并测试嵌套字段。否则旧版服务端可能悄悄删掉新的安全限制（例如 `deniedPaths`），然后照常执行。新增命令字段即使是 optional，发送前也要先确认对方支持。
2. **先保存原文，再解码**：agent 的原始消息和证据以原文保存，不能用解码或重新编码的结果覆盖。保存前按密钥处理规则脱敏，并记录脱敏位置；这里的原文指脱敏后的版本。
3. **需要保留未知字段的地方要明确声明**：用 `Schema.StructWithRest` 加 `Schema.Record(Schema.String, Schema.Unknown)`，嵌套对象也要分别处理。
4. **不能直接用 T3 的 `ForwardCompatibleUnion` 保存证据**：遇到未知类型时，它只保留类型名，丢弃其他内容，而且不能重新编码；`ForwardCompatibleUnionArray` 会直接去掉未知项。它们只适合显示。C3Code 的界面用「不支持的事件」占位，并能查看已保存的原文。
5. **影响状态或合并的未知事件必须停止处理**：服务端重建状态、verifier 给出结论或 MergeGate 判断时，不能跳过看不懂的事件。
6. **给非 TypeScript 客户端导出 JSON Schema**：使用 `Schema.toJsonSchemaDocument`，并在 CI 里检查变化。自定义检查不一定能完整导出，所以服务端仍要完整校验。"""

apply("c3code-approach.md", [
    ("- **线上数据预算从第一天写进测试**：快照不带原始工具输出，命令输出走单独的通道，按需订阅。", design),
    ("- 契约单独成包；Schema 优先；新字段一律 optional，保证前后兼容。",
     "- 契约单独成包，用 Effect Schema；只增不改，新字段一律 optional。optional 不等于可以忽略：命令要严格解码，新字段发送前要先确认对方支持（见 3.2 的契约解码规则）。"),
    ("- **TaskContract**（Zod schema）：", "- **TaskContract**（Effect Schema，严格解码）："),
    ("倾向 S2：TS 全栈，在 T3 的架构骨架上精简。不建议选 S3。",
     "倾向 S2：TS 全栈，在 T3 的架构骨架上精简。不建议选 S3。\n\n**最终选择（2026-11-30）：S2 + Effect。** 采用 T3 的技术选型和架构骨架，但不 fork，这样不用承担 T3 全部代码的维护成本。代价是 Effect 的学习曲线较陡；具体设计和应对办法见 3.2。"),
    ("3. ~~技术栈~~ **已定（2026-11-27）：S2 全栈 TypeScript；服务端用普通 TS + Zod，不用 Effect。** Zod schema 作为线上契约的唯一来源（单独的 contracts 包）；事件存储、outbox 和命令决策纯函数照常实现，不依赖框架。",
     "3. ~~技术栈~~ **已更新（2026-11-30）：S2 全栈 TypeScript，参考 T3 使用 Effect 和 Effect Schema。** 这取代了 2026-11-27 的决定（普通 TS + Zod，不用 Effect）。命令决策仍是普通的纯函数；Zod 只用来满足 SDK 依赖。设计见 3.2。是否采用 Vite+ 和 `effect-tsgo` 还没有决定。"),
])

apply("competitor-architecture.md", [
    ("C3Code 的 Zod 契约从第一天就要定好这条规则。", "C3Code 的 Effect Schema 契约从第一天就要定好这条规则。"),
    ("（在 Zod 契约上同样适用）", "（在 Effect Schema 契约上同样适用）"),
    ("## 7. 对 C3Code 的落地建议（TS + Zod，可验证定位）[判断]", "## 7. 对 C3Code 的落地建议（TS + Effect，可验证定位）[判断]"),
    ("4. **契约**：Zod schema 单独成包；规则是只增不改、新字段 optional，加上宿主最低版本和能力协商（Paradev + T3）。",
     "4. **契约**：Effect Schema 单独成包；规则是只增不改、新字段 optional，加上宿主最低版本和能力协商（Paradev + T3）。命令要严格解码，证据先保存原文再解码，详见 [c3code-approach.md](c3code-approach.md) 第 3.2 节。"),
])

apply("mechanisms-orca-vs-t3.md", [
    ("- **C3Code** [判断]：Zod 契约只增不改；宿主声明能力 + 最低宿主版本（Paradev 的规则）。",
     "- **C3Code** [判断]：Effect Schema 契约只增不改；宿主声明能力 + 最低宿主版本（Paradev 的规则）。命令严格解码，证据先保存原文再解码，不能直接用 T3 的 `ForwardCompatibleUnion` 保存证据（见 [c3code-approach.md](c3code-approach.md) 第 3.2 节）。"),
])
