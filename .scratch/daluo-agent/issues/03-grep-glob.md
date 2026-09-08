# 03 · grep / glob 工具实现（A1b 代码定位）

Type: task
Status: resolved
Blocked by:

## Question

加代码定位工具 grep + glob，让 agent 能自主探索真实代码库（roadmap A1b）。深度锚点：不是简单文件搜——是 agent 在**未知结构代码库**里定位相关代码的能力（多文件搜索、模式匹配、结果可消费）。

需实现：
- grep：内容搜索（正则/子串、递归、目录限定）→ 结果带文件+行号（agent 能据此 read_file）
- glob：文件名模式匹配（**/x.ts 之类）
- 性能约束：大代码库别整读（readdir 流式/忽略 node_modules/.git）
- dispatch schema 校验 + policy（搜索范围 cwd）+ daluoTools 注册

完成判据：单测（grep 命中/无命中/忽略 node_modules）+ 真实小代码库上定位（agent 能靠 grep 找到目标函数再 read_file）。
自审：subagent 对照 sirius grep/glob 语义审——是否真定位工具非「简化 ls/递归读」。

## Answer

grep/glob 工具实现完成（spec/grep-glob.md accepted）：
- **grep(pattern, path?)**：`rg --json -n` → 结构化 {path,lineNumber,line}[]（上限 250）。**glob(pattern, path?)**：`rg --files` → 文件列表（上限 100，相对 searchPath）。
- **ripgrep 子进程**（对齐 sirius-base/dsh）：忽略 node_modules/.git 用 `!**/node_modules/**` 递归（绝对 path 下 `!node_modules/**` 不生效——实测发现）。
- **实现定案**：rg 无命中 exit code 1 → 容忍返回空（合法非错误）；glob 结果统一转相对 searchPath；rg 未装报清晰 error。
- daluoTools 注册 grep/glob；4 用例全绿（找到/无命中/忽略 node_modules/glob 相对）+ 真实冒烟（daluo core 搜 readSet 定位到 tool-dispatch.ts:24）。
- A1b 完成。A1c 前置（03）已满足——04 可取了。
