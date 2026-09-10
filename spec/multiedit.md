# multiedit：多文件多处编辑（工具对齐批次 3）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 sirius-base multiedit / dsh str_replace_editor（dsh 无独立 multiedit）。与 edit 共享 edit-core.applyEdits 引擎。

## Problem Statement

agent 改多处代码（同一文件多处 / 跨文件）时，多次 edit 调用各自独立、非原子——中途失败留下半改状态。需要一个「多文件多处精确替换」工具，原子应用。

## 关键决策

1. **与 edit 关系**：新增工具 + 抽共享引擎 `edit-core.applyEdits(content, edits)`（纯函数，顺序精确替换，语义与 edit 单点一致）。`edit.ts` 改调 `applyEdits(content, [单op])`，行为不变（error message 加 `edit:` 前缀）。
2. **两阶段真原子**：阶段1 读所有涉及文件 + 内存顺序 apply（**任一 op 失败 → 一个字节都不写**，error 指明文件与 op 序号）；阶段2 顺序写盘（个别写失败 → 如实报告「已应用 N 个文件，X 失败」，不谎称全成功）。
3. **元数据**：`fileAccess.op='edit'`（read-first + 防陈旧 + 后置诊断）、`pathScoped`（多文件 cwd 白名单）、`readOnly=false`。
4. **policy 多 path**：pathScoped 分支扩展支持 `input.edits[].path`（逃逸检查 + ask paths 检查循环；相对路径重写仅单 path 工具——multiedit 要求绝对路径）。
5. **dispatch 多 path**：filePaths 从 `input.path` 或 `input.edits[].path` 提取；文件门循环 gateFileAccess + recordFileState。

## 契约影响

无。不动 schema/fold。

## Testing 判据

applyEdits：多处顺序替换（后一个 old 落在前一个 new 内）/ 任一失败整体失败（not found/ambiguous/old==new）/ replace_all。multieditTool：2 文件 3 处成功全部写盘；**某文件某 op 失败 → 所有文件零写入**（决定性断言）；缺字段/空 edits → error。policy：multiedit 多文件任一逃逸 cwd → deny。

## Out of Scope

apply_patch（unified diff 格式，sirius-base 有但 claudecode 亦无独立 MultiEdit，edit replace_all 覆盖多替换场景）；multiedit 的后置 LSP 诊断（多文件 diag 当前跳过，单文件 probe 不适配，未来按需扩展）。
