/**
 * **安装锁的可复现判据**（`P2`，spec/tech-stack.md 演进「依赖锁走 npm ci 判据」）。
 *
 * 为什么单独成文件：`verify-install.ts` 是顶层脚本（import 即执行），判据没法在单测里跑；
 * 把「锁指纹 + 是否被改写」这两条纯逻辑抠出来，判据就能被钉住，而不必为了测一行哈希去跑一次真装包。
 *
 * 口径：`npm ci` 的承诺是「严格按 lock 装、不按需改写」——所以装前/装后的 `package-lock.json`
 * **必须一字不差**（sha256 相同）。不同 = 这次安装改了依赖解析（锁与 manifest 不同步，或 npm 行为变了）
 * ⇒ 发布物不可复现，必须红，不能「装上了就算过」。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

/** 一个文件的 sha256（锁指纹）。 */
export function 文件指纹(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * 装前/装后锁指纹是否一致；返回 `undefined` = 一致（通过），否则返回人话错误。
 * 指纹为空（文件没生成/读不到）也归为错误——那说明 ci 判据根本不成立。
 */
export function 锁未被改写(装前: string, 装后: string): string | undefined {
  if (装前 === '' || 装后 === '') return '锁指纹为空：package-lock.json 没生成或读不到——npm ci 判据不成立'
  if (装前 !== 装后) {
    return `npm ci 改写了 package-lock.json（${装前.slice(0, 12)} → ${装后.slice(0, 12)}）：锁与 manifest 不同步，安装不可复现`
  }
  return undefined
}
