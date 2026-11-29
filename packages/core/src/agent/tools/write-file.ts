/** write_file 工具（spec/tools.md + spec/file-write.md）：**原子写**（同目录 tmp + rename），自动建父目录。失败 → error result。 */
import { readFile } from 'node:fs/promises'

import type { Tool } from '../tool.ts'
import { 串行写, 原子写文件 } from './atomic-write.ts'
import { 校验写前指纹 } from '../file-gate.ts'
import { 解码文本, 解码可写回, 有BOM, 文件字符集声明, 编码回原样 } from '../../net/charset.ts'
import { 解析路径 } from './agent-path.ts'
import { READ_FILE, WRITE_FILE } from './names.ts'

export const writeFileTool: Tool = {
  name: WRITE_FILE,
  present: (input) => ({ title: `写文件：${String(input.path ?? input.file_path ?? '')}`, kind: 'file-write' }),
  readOnly: false,
  pathScoped: true,
  /** 相对路径以**会话工作目录**为基点（`U-30`）。 */
  cwdScoped: true,
  fileAccess: { op: 'write' },
  // dispatch 级截止（spec/tool-registry.md 演进）：fs 类工具链上没有任何内部超时——
  // read/write 走 fs/promises（不认 AbortSignal），读到 FIFO 之类特殊文件会永久挂住 run（探针见 spec/compat-guards.md §3）。
  timeoutMs: 30_000,
  description:
    `写入内容到指定路径（自动创建父目录）。path 用绝对路径。覆盖已存在文件前须先用 ${READ_FILE} 查看过该文件（dispatch 强制，防覆盖未知内容）；新建文件可直接写。`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要写入的文件绝对路径' },
      content: { type: 'string', description: '文件内容' },
    },
    required: ['path', 'content'],
  },
  async run(input) {
    // path/content 由 dispatch 层 schema 校验保证（tools.md 校验收敛，run 不重复 typeof）
    const path = 解析路径(input.path as string, input)
    /**
     * **类型校验不许省**（`U-29`）：`input.content as string` 之后我对它调 `.includes()`
     * ⇒ 直接调用（绕过 dispatch 的 zod）传 `undefined` 会崩在自己手里。
     * 工具契约是「任何输入都返回 ToolOutcome」，与 `open_file` 的 path 校验同一条纪律。
     */
    if (typeof input.content !== 'string') {
      return { kind: 'error', message: `${WRITE_FILE}: content 必须是字符串（收到 ${input.content === undefined ? 'undefined' : typeof input.content}）` }
    }
    const content = input.content
    /**
     * **必须按目标文件的原编码写回**（`U-29`，四核心工具全量回归对抗抓到的 **P0**）。
     *
     * 现场：GBK 的 HTML 经 `read_file` 读成正确中文 → 原样 `write_file` 写回 ⇒ 磁盘变成 **UTF-8**，
     * 而 `<meta charset="gbk">` 还写着 gbk ⇒ **自相矛盾的文件**，再读就是 `涓枃` 乱码，浏览器同样乱码。
     * UTF-16 文件会被静默转成 UTF-8；UTF-8 的 BOM 会被丢掉。
     *
     * 根因：`read_file` 有 `解码文本`、`edit` 有 `编码回原样`+`有BOM`，**唯独 `write_file` 没有编码概念**
     * —— 三个写读核心工具对「一份文件是什么编码」这件事口径不一致。
     *
     * 现在与 `edit` 完全同款：读得出来且支持写回 ⇒ **按原编码 + 原 BOM** 写；
     * 认不出/不支持（GBK 等 Node 没有编码器）⇒ **fail loud、一个字节不动**（宁可不写，不能写坏）。
     * 目标不存在（新建）⇒ UTF-8、无 BOM。
     */
    /**
     * **写进去就读不回来的内容要拦**（`U-29`，P2）：`read_file` 在**字节**上判 NUL 并拒绝读回，
     * 所以 `write_file` 写含 NUL 的内容 = 造一个自己读不回来的文件（往返不可逆）。要看二进制请用 bash。
     */
    if (content.includes('\u0000')) {
      return {
        kind: 'error',
        message: `${WRITE_FILE}: content 含 NUL 字节 —— 写进去之后 ${READ_FILE} 会把它当二进制**拒绝读回**（往返不可逆）。`
          + '要写二进制请用 bash 的 `printf` / `dd`；这里只能写文本。',
      }
    }
    try {
      /**
       * **「读编码 → 编码 → 原子写」必须整段在同一把锁里**（`U-30`）：
       * 第一版把「读原字节判编码」放在 `串行写` 外面，于是并发的多份写各自先读、再依次拿锁 ——
       * 读的先后与写的先后脱钩，终态不再等于「最后提交的那份」
       * （`atomic-write.test.ts` 的「并发整份写：终态是最后提交的那份」当场抓到，9 版 vs 11 版）。
       */
      await 串行写(path, async () => {
        let 载荷: string | Buffer = content
        const 原字节 = await readFile(path).catch(() => undefined)
        // S1-B2：锁内复核 dispatch 注入的期望指纹（拿锁后再比一次，防「两 node 都过 gate」的丢更新）
        const 指纹错 = await 校验写前指纹(input, path, 原字节)
        if (指纹错 !== undefined) throw new Error(指纹错)
        if (原字节 !== undefined) {
          const 解码 = 解码文本(原字节, 文件字符集声明(path, 原字节))
          if (!解码可写回(解码)) {
            throw new Error(
              `${WRITE_FILE}: ${path} 的编码无法安全写回（${解码.如实 ?? `检测到 ${解码.编码}`}）—— `
              + '按 UTF-8 写回会把它变成乱码（GBK 文件里 `<meta charset>` 还写着 gbk 那种自相矛盾）。本次**没有改动**。'
              + `改法：先用 bash 的 \`iconv -f <编码> -t utf-8\` 转成 UTF-8 再写，或用 ${WRITE_FILE} 重建一份**新路径**的 UTF-8 文件。`,
            )
          }
          载荷 = 编码回原样(content, 解码.编码, 有BOM(原字节, 解码.编码))
        }
        // 串行 + 原子（`G2-38/39`）：同路径的并发写不互相截断、也不留半截文件
        await 原子写文件(path, 载荷)
      })
      return { kind: 'success', output: `已写入 ${path}` }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}
