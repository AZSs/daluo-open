/**
 * edit 工具（spec/edit-tool.md）：简单精确替换——old_string 必须唯一
 * （0 次 not found / >1 次 ambiguous 提示 / replace_all 全换）。
 * 工具本身纯函数（不感知 read-first 门——门在 dispatch 层）。
 */
import { readFile } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { 解析路径 } from './agent-path.ts'
import { EDIT, READ_FILE, WRITE_FILE } from './names.ts'
import { applyEdits } from './edit-core.ts'
import { 串行写, 原子写文件 } from './atomic-write.ts'
import { 校验写前指纹 } from '../file-gate.ts'
import { 解码文本, 解码可写回, 有BOM, 文件字符集声明, 编码回原样 } from '../../net/charset.ts'

export const editTool: Tool = {
  name: EDIT,
  present: (input) => ({ title: `改文件：${String(input.path ?? input.file_path ?? '')}`, kind: 'file-edit' }),
  readOnly: false,
  pathScoped: true,
  /** 相对路径以**会话工作目录**为基点（`U-30`）。 */
  cwdScoped: true,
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
    const path = 解析路径(input.path as string, input)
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
        /**
         * **按文件自己声明的字符集读写**（`P0`，2026-11-27 真机探针）：原先裸 `readFile(path,'utf8')`
         * + 写回 utf8 ⇒ **GBK / UTF-16 文件被静默改成 UTF-8 乱码**（`read_file` 明明能解码，
         * 两个工具对同一份文件用两套口径）。修法：与 `read_file` 同一个解码器，且**按原编码写回**。
         */
        const 字节 = await readFile(path)
        // S1-B2：锁内复核期望指纹（拿锁后、基于最新底稿写之前）
        const 指纹错 = await 校验写前指纹(input, path, 字节)
        if (指纹错 !== undefined) return { kind: 'error' as const, message: 指纹错 }
        const 解码 = 解码文本(字节, 文件字符集声明(path, 字节))
        /**
         * **读之前就判能不能写回**（fail loud，`P0`）：Node 没有 gbk 之类的原生编码器，
         * 读完了才发现写不了就白改；更坏的是原先静默写 utf8 ⇒ 整份文件变乱码。
         */
        if (!解码可写回(解码)) {
          return {
            kind: 'error' as const,
            message:
              `edit: 这个文件的编码无法安全写回（${解码.如实 ?? `检测到 ${解码.编码}`}），edit 只能按 UTF-8 / UTF-16LE / Latin-1 写回。`
              + '为避免写成乱码，本次**没有改动**。改法：先用 bash 的 `iconv -f <编码> -t utf-8` 转成 UTF-8 再编辑，'
              + `或用 ${WRITE_FILE} 以 UTF-8 重建整份内容。`,
          }
        }
        const r = applyEdits(解码.text, [{ old_string: oldString, new_string: newString, replace_all: replaceAll }])
        if (!r.ok) return { kind: 'error' as const, message: `edit: ${r.message}` }
        处数 = r.count
        降级 = r.降级 ?? []
        await 原子写文件(path, 编码回原样(r.text, 解码.编码, 有BOM(字节, 解码.编码)))
        return { kind: 'ok' as const }
      })
    } catch (error) {
      return { kind: 'error', message: `edit: 读写 ${path} 失败（${error instanceof Error ? error.message : String(error)}）` }
    }
    if (结果.kind === 'error') return { kind: 'error', message: 结果.message }
    return { kind: 'success', output: `已替换 ${处数} 处` + (降级.length > 0 ? `（用了降级匹配：${降级.join('→')} —— 对得上所以改了，但 old_string 与文件里的原文并不逐字相同）` : '') }
  },
}
