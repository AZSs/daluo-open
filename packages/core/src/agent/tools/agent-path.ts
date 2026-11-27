/**
 * **agent 面路径解析**（`U-30`）：读写工具解析**相对路径**时，统一以「会话工作目录」为基点。
 *
 * **为什么这一个函数值得单独拎出来**：跨工具契约对抗里抓到的两条 P0 都是「基准各说各的」——
 * ① `glob` 的输出相对 searchPath、而 `read_file` 按 `process.cwd()` 解析 ⇒ `ENOENT`
 *    （`path` 给绝对目录时必现）；
 * ② `git_commit` 的归属比对用 `config.cwd`，而 `edit` 落盘在会话工作目录 ⇒
 *    **会话真改动的那份没被提交**，用户看到「没有可提交的改动」。
 *
 * 根因同一个：`read_file` / `edit` / `write_file` / `multiedit` **根本没有「会话工作目录」这个概念**，
 * 直接把路径交给 fs（按 `process.cwd()` 解析）。而 HTTP server 的 `opts.cwd` 与进程 cwd 可以不同
 * （`tool-dispatch.ts` 那段 `cwdScoped` 注释写的就是这件事）⇒ 它们在错的目录里干活**且不报错**。
 *
 * 现在都走这里：`cwd` 由 dispatch 注入（取自 fold，与 policy 的执行基点是同一个值）；
 * 拿不到才退回 `process.cwd()`（SDK 直调/脚本场景）。
 */
import { isAbsolute, resolve } from 'node:path'

/** 注入进来的会话工作目录（`Tool.cwdScoped`），没有就是 `undefined`。 */
export function 会话工作目录(input: unknown): string | undefined {
  const cwd = (input as { cwd?: unknown } | null)?.cwd
  return typeof cwd === 'string' && cwd !== '' ? cwd : undefined
}

/**
 * 把模型给的路径解析成绝对路径：绝对路径原样（仍做一次 `resolve` 归一 `..`/`.`），
 * 相对路径以**会话工作目录**为基点（没有则 `process.cwd()`）。
 */
export function 解析路径(path: string, input: unknown): string {
  return isAbsolute(path) ? resolve(path) : resolve(会话工作目录(input) ?? process.cwd(), path)
}
