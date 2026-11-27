/**
 * read_file 工具（spec/tools.md + 对齐上游 claudecode FileReadTool）：读取文件 utf8 内容。
 * 上游护栏对齐：大文件预检（超 MAX_READ_BYTES 引导 offset/limit 分段读，防整读灌爆 LLM 上下文）+
 * 行范围读（offset/limit）+ limit 行数上限 + 二进制探测 + 单次输出字符上限。
 * dispatch 预算例外（spec/result-budget.md）：maxResultSizeChars=Infinity —— read 内容即代码本体，
 * 落盘再让模型 Read 会成环；尺寸由本工具自身语义护栏保证（整读字节 + 单次输出字符双 cap）。失败 → error result 不 throw。
 */
import { readFile, stat } from 'node:fs/promises'
import type { Tool } from '../tool.ts'
import { 解析路径 } from './agent-path.ts'
import { READ_FILE } from './names.ts'
import { fileHash } from '../content-hash.ts'
import { 侧车路径 } from '../tool-result-budget.ts'
import { TOOL_IMAGE_MAX_BYTES } from '../tool-images.ts'
import { 解码文本, 文件字符集声明 } from '../../net/charset.ts'
import { extname } from 'node:path'

/** 单次整读最大字节（照上游 maxSizeBytes 256KB）；超 → 引导 offset/limit 分段读。 */
export const MAX_READ_BYTES = 256 * 1024

/** 分段读单次最大行数（防 LLM 一次 offset 到尾/limit 无界——上游 maxTokens 后读护栏的近似）。 */
export const MAX_READ_LINES = 5000

/** 单次读返回文本最大字符（≈25k tokens 近似，对齐上游 Read token cap 100k）；超 → 引导缩 limit。 */
export const MAX_READ_OUTPUT_CHARS = 100_000

/** 全文 token **估算**口径（4 字符/token，与 `token-estimator` 的初始比一致）。
 *  不在工具层引 `TokenEstimator`——那是 session 层的自适应估算器（吃真实 usage 校准），
 *  工具不该反向依赖会话状态；这里要的是「给模型一个规模感」，不是计费口径。 */
const CHARS_PER_TOKEN = 4

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN)
}

/**
 * 行模型（切片 / 计数 / 续读坐标的**唯一口径**）：按 `\n` 切行，**末行换行不算额外一行**
 * （`'a\nb\n'` = 2 行；`''` = 0 行）。不这样定的话，每个以换行结尾的文件都会凭空多出一行空行，
 * 续读坐标就会指到一个不存在的行上——模型照抄 offset 只会读回空串。
 */
export function lineModel(content: string): string[] {
  if (content === '') return []
  const lines = content.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * 超预算读的返回**信封**（spec/result-budget.md §6「按预算读 + 精确续读坐标」，G2-32）。
 *
 * **为什么是信封而不是把提示写进文本**：判据要能被模型**和**消费方（呈现/测试/未来的检索层）
 * 结构化读出——「截断了」`truncated`、「下一段从哪读」`nextOffset`、「全文多大」`totalLines/totalTokens`。
 * 混在正文里的提示只能靠子串匹配，改一次文案就悄悄失效。
 */
export interface TruncatedReadEnvelope {
  truncated: true
  /** 本次返回内容的起始行号（1-based；等于调用方给的 offset，整读时为 1）。 */
  offset: number
  /** 本次返回的行数。 */
  lines: number
  /** **精确续读坐标**：下一次用 `offset=<nextOffset>`（`nextOffset === offset + lines`）。 */
  nextOffset: number
  /** 全文行数（精确——按 `lineModel` 口径）。 */
  totalLines: number
  /** 全文 token **估算**（4 字符/token）。 */
  totalTokens: number
  /** 本次之后还剩多少行 / 多少 token（估算）。 */
  remainingLines: number
  remainingTokens: number
  /** 本次返回的正文（**切在行边界**，不含半行）。 */
  content: string
  /** 人话一句：本次范围 + 还剩多少 + 下一句该怎么调（字段的派生呈现，不引入第二份真相）。 */
  hint: string
}

export const readFileTool: Tool = {
  name: READ_FILE,
  readOnly: true,
  pathScoped: true,
  /** 相对路径以**会话工作目录**为基点（`U-30`：与 glob/grep 的输出基准、policy 的执行基点同一个值）。 */
  cwdScoped: true,
  present: (input) => ({ title: `读文件：${String(input.path ?? input.file_path ?? '')}`, kind: 'file-read' }),
  fileAccess: { op: 'read' },
  // dispatch 级截止（spec/tool-registry.md 演进）：fs 类工具链上没有任何内部超时——
  // read/write 走 fs/promises（不认 AbortSignal），读到 FIFO 之类特殊文件会永久挂住 run（探针见 spec/compat-guards.md §3）。
  timeoutMs: 30_000,
  // dispatch 预算例外：read 永不落盘（上游 Read Infinity）；尺寸由工具语义护栏保证
  maxResultSizeChars: Number.POSITIVE_INFINITY,
  description:
    '读取指定路径文件的内容（utf8）。path 用绝对路径。大文件（>256KB）须用 offset/limit 分段读（offset=起始行号从 1，limit=行数），二进制文件拒绝。文件不存在或无权限时返回错误。重复读同一 offset/limit 且文件未变会返回「内容未变」提示（引用上文，无需空读）。'
    + '单次返回超上限（100k 字符）时**不报错**：返回截断到行边界的正文 + 精确续读坐标 nextOffset'
    + '（照它继续 offset= 就能无重叠无空洞拼回：各段**首尾相接**即原文，段末已带换行，别自己补）+ '
    + '全文规模 totalLines/totalTokens 与剩余量——别把截断内容当全文。'
    /**
     * **口径必须说清，不能自相矛盾**（`U-29`，四核心工具回归对抗抓到）：原来这句同时写着
     * 「逐字节切片」和「行尾归一化为 `\n`」—— 两句互斥，对 CRLF 文件只有后半句成立。
     * 现在的说法把**两种读法的差异**摆在明面上：分段/截断读是**按行切片、行尾统一成 `\n`**；
     * 整读是**原文**（CRLF / BOM 都保真）。要字节级原文就整读，要分页就接受行尾归一。
     */
    + '**分段/截断读**的正文是「按行切片 + 行尾统一成 `\n`」（CRLF 会变 LF，所以它不是文件的逐字节原文）；'
    + '**整读**（不给 offset/limit，且 ≤256KB）返回**原文**，CRLF 与 BOM 都保真。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '要读取的文件绝对路径' },
      offset: { type: 'number', description: '起始行号（从 1 开始；大文件用 offset/limit 分段读）', minimum: 1 },
      limit: { type: 'number', description: '读取行数（配合 offset 分段；单次上限 ' + String(MAX_READ_LINES) + ' 行）', minimum: 1 },
    },
    required: ['path'],
  },
  async run(input) {
    // path/offset/limit 基础类型已由 dispatch 层 schema 校验（tools.md 校验收敛）
    // **类型校验不许省**：绕过 dispatch 传 undefined ⇒ `resolve()` 直接崩（工具契约是「任何输入都返回 ToolOutcome」）
    if (typeof input.path !== 'string' || input.path.trim() === '') {
      return { kind: 'error', message: `${READ_FILE}: path 必须是非空字符串` }
    }
    const path = 解析路径(input.path, input)
    try {
      const size = (await stat(path)).size
      const offset = typeof input.offset === 'number' && input.offset >= 1 ? Math.floor(input.offset) : undefined
      const limit = typeof input.limit === 'number' && input.limit >= 1 ? Math.floor(input.limit) : undefined

      /**
       * **图片**（`G2-23`）：`read_file` 对图片不是「不支持」，而是**把图交给视觉那条管道** ——
       * 事件里的 `images` 字段本来就是为这件事存在的（MCP 截图工具走同一条路）。
       * 这里只登记**引用**（`path` 就是文件本身，不复制、不 base64）；真发不发由 `planToolImages`
       * 按「模型声明不声明视觉」定，所以正文里**如实说清**这件事（没声明视觉时那张图不会发出去，
       * 请求里会带一条说明告诉它怎么开）。
       */
      const 图 = 图片媒体类型(path)
      if (图 !== undefined) {
        if (size > TOOL_IMAGE_MAX_BYTES) {
          return {
            kind: 'error',
            message:
              `图片过大（${size} 字节 > 单张上限 ${TOOL_IMAGE_MAX_BYTES}）：本仓不缩图（缩图要引图像库）。` +
              `先用 bash 缩一份再读，例如 \`sips -Z 1600 <in> --out /tmp/small.png\`（macOS）或 \`convert <in> -resize 1600x /tmp/small.png\`。`,
          }
        }
        return {
          kind: 'success',
          output:
            `这是一张图片（${图}，${size} 字节）：已登记为本次结果的**图像附件**。` +
            `模型声明了视觉输入时，它会随下一轮请求一起发出去；没声明的话请求里会有一条说明（配 DALUO_LLM_VISION=1 后重试）。` +
            `本工具**不**做 OCR —— 要文字请先转文本（或让用户描述）。`,
          images: [{ path, mediaType: 图, bytes: size }],
        }
      }
      /**
       * **PDF**（`G2-04`）：**明确报不支持 + 指路**。不内建解析器：PDF 是二进制 + 压缩流 + 排版指令，
       * 解出来的是「一堆碎片化的行」，喂给模型比不给更坏（它会拿碎片当正文推理）。要文字就**先转成文本**。
       */
      if (extname(path).toLowerCase() === '.pdf') {
        return {
          kind: 'error',
          message:
            `这是 PDF：${READ_FILE} **不解析 PDF**（解出来是一堆排版碎片，比不读更坏）。要里面的文字先用 bash 转成文本：` +
            '`pdftotext <file.pdf> - | head -200`（poppler；没有就 `brew install poppler` / apt 装 poppler-utils），' +
            '或用 `mutool draw -F txt <file.pdf>`。转出来的文本再用本工具读。',
        }
      }

      // 护栏 1（上游 maxSizeBytes）：整读超限 → 引导分段，不把 250KB+ 灌给 LLM
      if (size > MAX_READ_BYTES && !(offset && limit)) {
        return {
          kind: 'error',
          message:
            `文件过大（${size} bytes > ${MAX_READ_BYTES}），不能整读。` +
            `请用 offset/limit 分段读（offset=起始行号，limit=行数），或先 grep 定位内容。`,
        }
      }
      // 护栏 2：分段单次行数上限（防一次 offset 到尾 / limit 无界）
      if (limit !== undefined && limit > MAX_READ_LINES) {
        return { kind: 'error', message: `单次读取行数超上限（${limit} > ${MAX_READ_LINES}）。请缩小 limit 分批读。` }
      }

      /**
       * **按字节读，再按「文件里的声明」解码**（`G2-02`，spec/tools.md 演进节）。
       *
       * 此前固定 `readFile(path, 'utf8')` —— 一个 GBK / UTF-16 文件（或一个 `<meta charset>` 说得很清楚
       * 的 HTML）到模型手里就是一片乱码，而工具**什么都不说**（静默 mojibake 比报错更坏：模型会拿乱码
       * 当正文推理）。口径与 `net/charset.ts`（`G2-05`）完全一致：**只认声明**（BOM / 文件内的 meta）、
       * **不认识就如实说**、**不猜**（不做「试 GBK／试 Big5」）。
       */
      const 字节 = await readFile(path)
      const 解码 = 解码文本(字节, 文件字符集声明(path, 字节))
      const content = 解码.text
      /** 解码不干净时那句必须带上（`G2-02`）：**静默 mojibake 比报错更坏**。放正文最前面，不会被尾部截断吃掉。 */
      const 编码告知 = 解码.如实 === undefined ? '' : `[编码] ${解码.如实}\n`
      // **工件完整性校验**（`G2-34` 第四格 / `G2-36`）：溢出产物旁边有落盘时的指纹侧车 ⇒ 比一次。
      // 比不上的含义是「这份字节不是当初那份」（外部改写 / 磁盘截断 / 手滑覆盖）——那时**必须明说**：
      // 把脏字节当依据比读不到更坏（上游的 `ArtifactCorruptionError` 就是这条）。侧车不在 ⇒ 照旧读
      // （老产物 / 普通文件都没有侧车，这条判据只在有的地方生效 —— 不假装能验天下所有文件）。
      const 侧车 = await readFile(侧车路径(path), 'utf8').then(
        (t) => JSON.parse(t) as { sha256?: unknown; bytes?: unknown },
        () => undefined,
      )
      if (侧车 !== undefined && typeof 侧车.sha256 === 'string' && 侧车.sha256 !== '') {
        const 实际 = fileHash(content)
        if (实际 !== 侧车.sha256) {
          return {
            kind: 'error',
            message:
              `工件损坏：${path} 的内容与落盘时记下的指纹对不上（记的是 ${侧车.sha256}，现在是 ${实际}）——` +
              '它可能被外部改写 / 截断。**别拿它当依据**：重跑产生它的那条工具命令（或改用源头文件）再读。',
          }
        }
      }
      // 护栏 3：二进制探测（null byte）——文本工具不读二进制。**在字节上判**（解码成字符串之后
      // 已经看不出原始 NUL），但**带 BOM 的 UTF-16 例外**：那种文件整篇都是 0x00，而 BOM 是
      // 文件自己说的「我是 UTF-16 文本」—— 拿 NUL 当二进制证据会把它误拒（实测：UTF-16LE 的
      // 「中文内容」被这条护栏挡在门外）。
      const 是UTF16文本 = 解码.编码.startsWith('utf-16')
      if (字节.indexOf(0) !== -1 && !是UTF16文本) {
        return {
          kind: 'error',
          message:
            `文件是二进制（含 null byte），${READ_FILE} 只读文本。` +
            // 两句**具体出口**（`G2-04`）：①最常见的「像二进制其实是文本」是不带 BOM 的 UTF-16 ——
            // 本仓**不猜**编码（猜错同样是乱码，且说不清依据），但要把路指出来；②想看二进制里的
            // 可读片段，`strings` 是通用的一步（不用知道这是什么格式）。
            `（若它其实是**不带 BOM 的 UTF-16**：本仓不猜编码 —— 转成 UTF-8，或补一个 BOM 再读。` +
            `想看里面可读的片段：用 bash 跑 \`strings <file> | head -50\`。）`,
        }
      }

      // 行范围读：窗口 [offset-1, offset-1+limit)；整读（无 offset/limit）窗口 = 全文、返回**原文**（零回归）。
      const allLines = offset || limit ? lineModel(content) : undefined
      const windowLines =
        allLines === undefined
          ? undefined
          : allLines.slice(
              offset !== undefined ? offset - 1 : 0,
              limit !== undefined ? (offset ?? 1) - 1 + limit : undefined,
            )
      /**
       * **分段读的正文要逐字节精确**（`U-12`，2026-11-27 真机探针）：`lineModel` 会去掉尾部空元素，
       * 于是 `join('\n')` 出来的正文**丢掉了窗口末行的换行**。后果有两个：
       * ① 模型照 `nextOffset` 一段段拼回去，**每个边界都少一个 `\n`**（实测 194400 字节的文件拼出 194398）；
       * ② 单行窗口 `offset=3 limit=1` 拿到的 `L3` 不是文件里那行 `L3\n`。
       * 而工具描述明写「照它继续 offset= 就能无重叠无空洞拼回全文」—— 那句话当时是假的。
       * 判法：源文件在那行之后**还有内容**（或全文本身以换行结尾）⇒ 补回 `\n`。
       */
      const 窗口末行 = (offset ?? 1) - 1 + (windowLines?.length ?? 0)
      // 空窗口（offset 越界）**不加换行**：那会变成「读到一行空内容」的假象
      const 后面还有 = windowLines !== undefined && windowLines.length > 0 && (窗口末行 < (allLines?.length ?? 0) || content.endsWith('\n'))
      const text = windowLines ? windowLines.join('\n') + (后面还有 ? '\n' : '') : content
      // 空文件提示（对齐上游 Read 空文件警告；避免模型把空结果当「读取失败」）
      if (!offset && !limit && content === '') {
        return { kind: 'success', output: '(空文件——无内容可读)' }
      }
      // 护栏 4（演进，G2-32）：单次返回超字符上限 → **截断到行边界 + 给精确续读坐标**，不再一 error 了之。
      // 缺口原本是什么：旧行为只给「请缩小 limit」的引导，不给坐标 ⇒ 模型只能重试/瞎猜 offset
      // （改多大？还剩多少？读到哪了？），而这正是它「以为读完了」的温床（漏读比多读贵得多）。
      if (text.length > MAX_READ_OUTPUT_CHARS) {
        const all = allLines ?? lineModel(content)
        const chunkLines = windowLines ?? all
        const firstLine = chunkLines[0] ?? ''
        // 行粒度切不开的情形（第 1 行自己就超预算，如 minified/单行 JSON）：截了也给不出「无空洞」的
        // 续读坐标 ⇒ **不假装截断**，如实报错 + 全文规模自证 + 具体出口。
        if (firstLine.length > MAX_READ_OUTPUT_CHARS) {
          return {
            kind: 'error',
            message:
              `读取内容过大：第 ${offset ?? 1} 行是超宽单行（${firstLine.length} 字符 > ${MAX_READ_OUTPUT_CHARS}），` +
              `行粒度切不开——截断给不出无空洞的续读坐标。全文 ${content.length} 字符 / ${all.length} 行` +
              `（约 ${estimateTokens(content.length)} tokens）。` +
              `出口：先用 grep 定位目标片段，或用 bash（head -c / cut）切成多行后再读；` +
              `也可以缩小 limit 先读到它前面的内容。`,
          }
        }
        // 截断：逐行累加到装不下为止（至少保一行，否则坐标推不动）——**切在行边界**，不切半行。
        let kept = 0
        let keptChars = 0
        for (const line of chunkLines) {
          const add = kept === 0 ? line.length : line.length + 1
          /**
           * **预留「段末边界换行」那 1 个字符**（`U-27`，第二轮对抗审查抓到的回归）。
           *
           * 第一版（`U-26`）在补换行会越界时**不补** —— 结果是 cap 边界上段末没有换行，
           * 而 `nextOffset` 指向下一行 ⇒ **照 nextOffset 拼回去会丢那一个换行**（实测原文 100006 / 拼回 100005），
           * 正是 `U-24` 花力气修好的「逐字节往返」。为了守住 cap 而破坏往返，等于修一个坏一个。
           *
           * 现在把换行算进预算：每收一行都预留 1 字符给它后面的换行 ⇒ 收完必然装得下 `content + '\n'`，
           * 于是既能补换行（往返成立）又不越 cap。
           */
          if (kept > 0 && keptChars + add + 1 > MAX_READ_OUTPUT_CHARS) break
          keptChars += add
          kept += 1
        }
        const chunkOffset = offset ?? 1
        const nextOffset = chunkOffset + kept
        /**
         * **「这一行连它自己的换行都装不下」⇒ 明确拒绝，不许悄悄丢换行**（`U-27`）。
         *
         * 极端角：单行长度**恰好等于** cap，而后面还有行。补上段末换行会超 1 个字符 ——
         * 悄悄不补就破坏「按 nextOffset 逐字节拼回」的往返保证（`U-24` 的核心契约）。
         * 按本文件既有纪律（`firstLine > cap` 时「不假装截断」）：**这种 chunk 给不出字节精确切片 ⇒ 报错 + 出口**。
         */
        const 后面还有行 = kept < chunkLines.length || nextOffset - 1 < all.length
        if (后面还有行 && keptChars + 1 > MAX_READ_OUTPUT_CHARS) {
          return {
            kind: 'error',
            message:
              `读取内容过大：第 ${String(chunkOffset)} 行有 ${String(chunkLines[0]?.length ?? 0)} 字符，`
              + `**连它自己的换行都装不下**（上限 ${String(MAX_READ_OUTPUT_CHARS)}，还差 1 个字符）——`
              + '给不出字节精确的续读切片，所以不假装截断。'
              + `出口：用 grep 定位片段，或用 bash（head -c / cut）切成多行后再读；也可以缩小 limit 先读它前面的内容。`,
          }
        }
        const remainingLines = Math.max(0, all.length - (nextOffset - 1))
        const remainingTokens = estimateTokens(all.slice(nextOffset - 1).join('\n').length)
        const totalTokens = estimateTokens(content.length)
        // 下一行自己就超预算（行粒度切不开）⇒ **hint 必须说出来**：不提示的话，模型照 hint 走
        // 就是那一步必错（它会拿到 error），而 hint 是模型会盲抄的字段。
        const nextIsUnreadable = (chunkLines[kept]?.length ?? 0) > MAX_READ_OUTPUT_CHARS
        return {
          kind: 'success',
          output: {
            truncated: true,
            offset: chunkOffset,
            lines: kept,
            nextOffset,
            totalLines: all.length,
            totalTokens,
            remainingLines,
            remainingTokens,
            // 同上：截断段后面还有行 ⇒ 补回边界换行（否则按 nextOffset 拼回去会每段少一个 `\n`）
            /**
             * **信封不许超自定 cap**（`U-26`）：补边界换行后如果恰好超出 `MAX_READ_OUTPUT_CHARS`，
             * 就不补（`content` 少一个换行但**绝不越界**）。判据在下面 `断言` 之外由测试钉住。
             * 为什么不是「多给一个字符」：cap 是给调用方的**预算承诺**，承诺一旦可以超就不是承诺。
             */
            content: ((): string => {
              const 本体 = chunkLines.slice(0, kept).join('\n')
              const 要换行 = kept < chunkLines.length || nextOffset - 1 < all.length || content.endsWith('\n')
              if (!要换行) return 本体
              return 本体.length + 1 <= MAX_READ_OUTPUT_CHARS ? `${本体}\n` : 本体
            })(),
            hint:
              (编码告知 === '' ? '' : 编码告知.trimEnd() + ' ') +
              `本次返回第 ${chunkOffset}–${nextOffset - 1} 行（全文 ${all.length} 行，约 ${totalTokens} tokens）；` +
              `还有 ${remainingLines} 行（约 ${remainingTokens} tokens）未读——` +
              (nextIsUnreadable
                ? `**第 ${nextOffset} 行是超宽单行**（行粒度切不开，直接读它会被拒）：先 grep 定位、` +
                  `或用 bash（head -c / cut）切成多行，也可以 offset=${nextOffset + 1} 跳过它。`
                : `继续读用 offset=${nextOffset} limit=${Math.min(MAX_READ_LINES, Math.max(remainingLines, 1))}，` +
                  `照 nextOffset 接力可无重叠无空洞拼回全文（各段**首尾相接**即原文，段末已带换行，别自己补换行）。`),
          } satisfies TruncatedReadEnvelope,
          // 截断信封也要带结构化载荷（否则渲染层对「读了一半」的卡片只能回落文本）
          data: {
            path: String(input.path ?? ''),
            bytes: 字节.length,
            lines: lineModel(content).length,
            partial: true,
          },
        }
      }
      /**
       * 结构化载荷（`X-01`，spec/tool-result-data.md）：工具卡显示「a.ts · 3.2 KB · 120 行」，
       * 而不是把第一行内容铺上去。
       *
       * **`bytes` 用磁盘字节数**（`字节.length`），不是重编码后的 UTF-8 长度：后者对带 BOM 的文件、
       * GBK/UTF-16 解码后的正文都**不等于文件大小**（第一轮审查 P1-1 抓的就是这个）。
       * `lines` 是**全文**行数（这个文件的规模）；`partial` 只在**真的只返回了一部分**时给。
       */
      const 返回片段 = windowLines !== undefined && !(windowLines.length === allLines?.length)
      return {
        kind: 'success',
        output: 编码告知 + text,
        data: {
          path: String(input.path ?? ''),
          bytes: 字节.length,
          lines: lineModel(content).length,
          ...(返回片段 ? { partial: true } : {}),
        },
      }
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  },
}

/** 图片扩展名 → MIME（**只认这四种**：它们才是各家 provider 都吃的图像输入）。不认识的返回 undefined。 */
function 图片媒体类型(path: string): string | undefined {
  switch (extname(path).toLowerCase()) {
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.gif': return 'image/gif'
    case '.webp': return 'image/webp'
    default: return undefined
  }
}
