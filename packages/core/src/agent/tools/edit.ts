/**
 * edit 工具（spec/edit-tool.md）：简单精确替换——old_string 必须唯一
 * （0 次 not found / >1 次 ambiguous 提示 / replace_all 全换）。
 * 工具本身纯函数（不感知 read-first 门——门在 dispatch 层）。
 */
import { readFile } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { EDIT, READ_FILE } from './names.ts'
import { applyEdits } from './edit-core.ts'
import { 串行写, 原子写文件 } from './atomic-write.ts'

export const editTool: Tool = {
  name: EDIT,
  present: (input) => ({ title: `改文件：${String(input.path ?? input.file_path ?? '')}`, kind: 'file-edit' }),
  readOnly: false,
  pathScoped: true,
  fileAccess: { op: 'edit' },
  // dispatch 级截止（spec/tool-registry.md 演进）：fs 类工具链上没有任何内部超时——
  // read/write 走 fs/promises（不认 AbortSignal），读到 FIFO 之类特殊文件会永久挂住 run（探针见 spec/compat-guards.md §3）。
  timeoutMs: 30_000,
  description:
    `替换文件中的精确文本（old_string → new_string）。path 用绝对路径；修改前须先 ${READ_FILE} 过该文件；old_string 须唯一（含足够上下文），除非 replace_all。`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要编辑的文件绝对路径' },
      old_string: { type: 'string', description: '要替换的精确文本（须唯一）' },
      new_string: { type: 'string', description: '替换后的文本' },
      replace_all: { type: 'boolean', description: '替换全部出现（默认 false）' },
      instruction: { type: 'string', description: '一句话说明**这次改什么 / 为什么**（可选）——会出现在权限确认里，让用户看得懂在批什么' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  async run(input) {
    const path = input.path as string
    const oldString = input.old_string as string
    const newString = input.new_string as string
    const replaceAll = input.replace_all === true

    // **读-改-写整段进串行段**（`G2-39`，spec/file-write.md）：两个 edit 同时改同一文件时，
    // 各自「读同一份底稿 → 整份写回」会把对方那次改动整段丢掉（lost update），而两边都报成功。
    let 结果: { kind: 'ok' } | { kind: 'error'; message: string }
    let 处数 = 0
    // 用过哪几级降级匹配（`G2-07`）：**如实说** —— 模型下次该把 old_string 抄准一点（一次降级
    // 是「文件里有行尾空白/标点不同」，而不是「工具在猜」；但连着降级说明它在凭记忆写上下文）。
    let 降级: readonly string[] = []
    try {
      结果 = await 串行写(path, async () => {
        const content = await readFile(path, 'utf8')
        const r = applyEdits(content, [{ old_string: oldString, new_string: newString, replace_all: replaceAll }])
        if (!r.ok) return { kind: 'error' as const, message: `edit: ${r.message}` }
        处数 = r.count
        降级 = r.降级 ?? []
        await 原子写文件(path, r.text)
        return { kind: 'ok' as const }
      })
    } catch (error) {
      return { kind: 'error', message: `edit: 读写 ${path} 失败（${error instanceof Error ? error.message : String(error)}）` }
    }
    if (结果.kind === 'error') return { kind: 'error', message: 结果.message }
    return { kind: 'success', output: `已替换 ${处数} 处` + (降级.length > 0 ? `（用了降级匹配：${降级.join('→')} —— 对得上所以改了，但 old_string 与文件里的原文并不逐字相同）` : '') }
  },
}
