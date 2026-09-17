#!/usr/bin/env node
/**
 * 把 dsh 的**文件类型图标层**（按语言的全彩方形图标 + 传统类型的文件形/标记）逐字移植成
 * daluo 页面的 icons-core 区段。与 port-tokens.mjs 同一条生成器纪律：
 *   读 dsh 源文件 → 只做机械的事（提取、改名）→ 产出可贴进 packages/server/src/ui.ts 的区段。
 *
 * 四张源表：
 *   · code-file-icon-artwork.ts —— 48 种语言的全彩方形图标（内嵌 SVG 标记，含实例 id 占位符）
 *   · code-file-types.ts        —— 语言分类（名字精确 / 前缀 / 后缀 / 扩展名 → 语言）
 *   · FileTypeIcon.tsx          —— 传统类型分类（扩展名 / 名字 → 类别）+ 文件形/折角/各类标记的字形
 *
 * 用法：node .scratch/dsh-style-port/port-icons.mjs > /tmp/icons-block.js
 *      （对照后贴进 ui.ts 的 /* icons-core:start … end *\/ 之间；判据钉住键数与键名）
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const DSH = '/Users/zhangzhi/Documents/myproject/deepseek-harness/packages/client/ui-primitives/src'
const SRC = {
  artwork: join(DSH, 'code-file-icon-artwork.ts'),
  codeTypes: join(DSH, 'code-file-types.ts'),
  fileTypeIcon: join(DSH, 'FileTypeIcon.tsx'),
}

const artworkSrc = readFileSync(SRC.artwork, 'utf8')
const codeTypesSrc = readFileSync(SRC.codeTypes, 'utf8')
const fileTypeIconSrc = readFileSync(SRC.fileTypeIcon, 'utf8')

/** 从 TS 源里抠出「键 → 字符串字面量」的表（单行一项；先数清源里的行数，少一行都是提取 bug）。 */
function extractStringMap(source, declaration) {
  const at = source.indexOf(declaration)
  if (at < 0) throw new Error(`找不到声明：${declaration}`)
  const end = source.indexOf('\n}', at)
  const lines = source.slice(at, end).split('\n').slice(1)
  const out = {}
  const re = /^  '?([a-z0-9._+\-]+)'?: '((?:[^'\\]|\\.)*)',?$/
  for (const line of lines) {
    if (line.trim() === '') continue
    const m = re.exec(line)
    if (m === null) throw new Error(`提取不了这行（表 ${declaration}）：${line}`)
    out[m[1]] = m[2]
  }
  return out
}

/** 抠出「readonly [前缀/后缀, 类型]」的元组表。锚点用 '= ['（类型标注里也有方括号）。 */
function extractTupleList(source, declaration) {
  const at = source.indexOf(declaration)
  if (at < 0) throw new Error(`找不到声明：${declaration}`)
  const open = source.indexOf('= [', at)
  const seg = source.slice(open + 2, source.indexOf('\n]', open) + 1)
  const out = []
  const re = /\['([^']+)', '([a-z-]+)'\]/g
  let m
  while ((m = re.exec(seg)) !== null) out.push([m[1], m[2]])
  return out
}

// ── ① 语言图标 artwork（48 键；__DSH_CODE_ICON_INSTANCE__ 占位符保留——渲染时换实例 id） ──
const CODE_ART = extractStringMap(artworkSrc, 'export const CODE_FILE_ARTWORK = Object.freeze({')
if (Object.keys(CODE_ART).length !== 48) throw new Error(`语言图标应为 48 键，实得 ${Object.keys(CODE_ART).length}`)

// ── ② 语言分类（code-file-types.ts 的四张表，顺序即优先级） ──
const CODE_NAME = extractStringMap(codeTypesSrc, 'const FILE_NAME_TYPES')
const CODE_EXT = extractStringMap(codeTypesSrc, "const EXTENSION_TYPES: Readonly<Record<string, CodeFileType>>")
const CODE_PREFIX = extractTupleList(codeTypesSrc, 'const FILE_NAME_PREFIX_TYPES')
const CODE_SUFFIX = extractTupleList(codeTypesSrc, 'const FILE_NAME_SUFFIX_TYPES')

// ── ③ 传统类型分类（FileTypeIcon.tsx） ──
const TRAD_EXT = extractStringMap(fileTypeIconSrc, 'const EXTENSION_TYPES: Readonly<Record<string, ClassifiedFileType>>')
const TRAD_NAME = extractStringMap(fileTypeIconSrc, 'const NAME_TYPES: Readonly<Record<string, ClassifiedFileType>>')

// ── ④ 字形（FileTypeIcon.tsx 的常量逐字抄：文件身/折角/各类标记 + 目录形） ──
const GLYPH = {
  body: /const FILE_BODY = '([^']*)'/.exec(fileTypeIconSrc)[1],
  fold: /const FILE_FOLD = '([^']*)'/.exec(fileTypeIconSrc)[1],
  markTransform: /const FILE_MARK_TRANSFORM = '([^']*)'/.exec(fileTypeIconSrc)[1],
  largeMarkTransform: /const LARGE_FILE_MARK_TRANSFORM = '([^']*)'/.exec(fileTypeIconSrc)[1],
  folderMarkTransform: /const FOLDER_MARK_TRANSFORM = '([^']*)'/.exec(fileTypeIconSrc)[1],
  folder: /d="((?:[^"\\]|\\.)*)"\n\s+fill="currentColor"/.exec(
    fileTypeIconSrc.slice(fileTypeIconSrc.indexOf('function FolderGlyph')),
  )[1],
  folderLine: /transform=\{FOLDER_MARK_TRANSFORM\}>\s*<path d="([^"]+)" stroke/.exec(fileTypeIconSrc)[1],
  // 各类标记：<g data-file-type-mark> 的孩子（path 列表；html 那条带 fillRule）
  marks: {},
}

// 每个传统类型的 mark：从 glyph(type) 的 case 里抠 path d 列表 + 是否大变换
for (const type of ['code', 'excel', 'html', 'image', 'markdown', 'pdf', 'ppt', 'video', 'word']) {
  const caseAt = fileTypeIconSrc.indexOf(`case '${type}':`)
  const caseEnd = fileTypeIconSrc.indexOf('case \'', caseAt + 10) < 0
    ? fileTypeIconSrc.indexOf('/* v8 ignore next -- closed-union backstop', caseAt)
    : fileTypeIconSrc.indexOf("case '", caseAt + 10)
  const seg = fileTypeIconSrc.slice(caseAt, caseEnd)
  const ds = [...seg.matchAll(/d="((?:[^"\\]|\\.)*)"/g)].map((m) => m[1])
  if (ds.length === 0) throw new Error(`${type} 没抠到标记 path`)
  GLYPH.marks[type] = {
    large: seg.includes('LARGE_FILE_MARK_TRANSFORM'),
    rule: type === 'html' ? 'evenodd' : '',
    ds,
  }
}

// ── 输出（键名字典序稳定；值原样——它是静态 SVG 标记，不含反引号/模板语法，生成器断言过） ──
const artValues = Object.values(CODE_ART)
for (const v of artValues) {
  if (v.includes('`') || v.includes('${')) throw new Error('artwork 含模板语法——不能进 UI_JS 模板')
  if (/<script/i.test(v) || /\son\w+=/.test(v)) throw new Error('artwork 含脚本/事件属性——拒绝')
}
for (const v of [...Object.values(CODE_NAME), ...Object.values(CODE_EXT), ...Object.values(TRAD_EXT), ...Object.values(TRAD_NAME)]) {
  if (v.includes('`')) throw new Error('分类值含反引号')
}

const q = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
const mapLit = (obj) => '{\n' + Object.keys(obj).sort().map((k) => `    ${q(k)}: ${q(obj[k])},`).join('\n') + '\n  }'

console.log(`/* icons-core:start —— 生成区段（node .scratch/dsh-style-port/port-icons.mjs；源：dsh ui-primitives
     code-file-icon-artwork.ts / code-file-types.ts / FileTypeIcon.tsx，2026-09-17）。判据钉键数：
     CODE_ART 必须 48 键、CODE_NAME 28、CODE_EXT 107、TRAD_EXT 49、TRAD_NAME 3。 */
  var CODE_ART = ${mapLit(CODE_ART)}
  var CODE_NAME = ${mapLit(CODE_NAME)}
  var CODE_EXT = ${mapLit(CODE_EXT)}
  var CODE_PREFIX = ${JSON.stringify(Object.fromEntries(CODE_PREFIX))}
  var CODE_SUFFIX = ${JSON.stringify(Object.fromEntries(CODE_SUFFIX))}
  var TRAD_EXT = ${mapLit(TRAD_EXT)}
  var TRAD_NAME = ${mapLit(TRAD_NAME)}
  var GLYPH = ${JSON.stringify(GLYPH)}
/* icons-core:end */`)
