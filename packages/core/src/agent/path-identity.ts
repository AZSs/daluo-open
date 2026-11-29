/**
 * **路径/写集身份的唯一归一化点**（2026-11-29 系统性收口）。
 *
 * 为什么单独成模块：`process.cwd()` vs 会话 cwd、绝对/相对、`\` vs `/`、`.`/`..`、尾斜杠、glob 前缀
 * 这些差异此前散落在 file gate / 工具 / policy / 写集加边四处，各写一份就必然漂移（S1 的 multiedit
 * 键、S7 的根 `**` 与目录字面量都是这么漏的）。文件门、工具、validateWorkflow 一律调这里。
 */
import { resolve } from 'node:path'

/** 把用户/模型给的路径归一成**绝对、`/` 分隔、无 `.`/`..`** 的形式（空串原样返回）。 */
export function normalizePath(raw: string, cwd?: string): string {
  const p = raw.trim()
  if (p === '') return p
  const 基准 = cwd !== undefined && cwd !== '' ? cwd : process.cwd()
  return resolve(基准, p.replaceAll('\\', '/')).replaceAll('\\', '/')
}

/** 写集条目的归一（相对路径保持相对；只统一分隔符、去 `./`、折叠 `//`、去尾斜杠）。 */
export function normalizeWriteGlob(raw: string): string {
  let s = raw.trim().replaceAll('\\', '/')
  while (s.startsWith('./')) s = s.slice(2)
  s = s.replace(/\/+/g, '/')
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  return s
}

/** glob 的**字面前缀**（第一个通配符之前的部分；无通配符 = 整个路径）。 */
export function literalPrefix(p: string): string {
  const i = p.search(/[*?[\]{}]/)
  return i < 0 ? p : p.slice(0, i)
}

/** glob 的基目录（字面前缀里最后一个 `/` 之前）。 */
function baseDir(p: string): string {
  const 前缀 = literalPrefix(p)
  const i = 前缀.lastIndexOf('/')
  return i < 0 ? '' : 前缀.slice(0, i)
}

function coversLiteral(glob: string, 字面: string): boolean {
  const 前缀 = literalPrefix(glob)
  // 字面量作为**目录**声明时也覆盖其下路径（`src` 与 `src/**` 相交）
  return 字面.startsWith(前缀) || 前缀.startsWith(`${字面}/`)
}

function onePairIntersects(a: string, b: string): boolean {
  const A = normalizeWriteGlob(a)
  const B = normalizeWriteGlob(b)
  const aGlob = /[*?[\]{}]/.test(A)
  const bGlob = /[*?[\]{}]/.test(B)
  if (!aGlob && !bGlob) {
    // 字面 vs 字面：相等，或一方是另一方的目录前缀（`src` 覆盖 `src/a.ts`）
    return A === B || A.startsWith(`${B}/`) || B.startsWith(`${A}/`)
  }
  if (!aGlob) return coversLiteral(B, A)
  if (!bGlob) return coversLiteral(A, B)
  // 两个 glob：基目录相同 / 一方在另一方之内 ⇒ 可能相交（保守，宁可多一条边也不漏冲突）
  const ab = baseDir(A)
  const bb = baseDir(B)
  // 根锚定（`**/*.ts` 的前缀为空）覆盖一切：空基目录必须判相交，否则最常见的根 glob 全漏
  if (ab === '' || bb === '') return true
  return ab === bb || ab.startsWith(`${bb}/`) || bb.startsWith(`${ab}/`)
}

/** 两份写集是否有任一对路径可能相交（S7 的自动加边判据）。 */
export function writeSetsIntersect(a: readonly string[], b: readonly string[]): boolean {
  return a.some((x) => b.some((y) => onePairIntersects(x, y)))
}
