/**
 * **写盘后是否 `fsync`**（`spec/file-write.md` 的「未修」第一条，2026-11-27 用户拍板做成旋钮）。
 *
 * 为什么默认关：`fsync` 让每次写都付一次**磁盘同步**代价，而写文件是高频操作
 * （一次会话几十次）—— 默认开会把批量小写入放大成几十次同步延迟。
 * 为什么要有：断电/内核崩溃时，`rename` 之后的数据可能还在页缓存里没落盘，
 * 用户拿到的是「文件在、内容是旧的或半截」。需要这条保证的人（发布产物、账本、备份）打开它。
 *
 * 语义：
 * - `1` / `true` / `on` ⇒ 写 tmp 后 `fsync`，**再** `rename`（顺序不能反：先 rename 再 fsync 就不保证目录项落盘）；
 * - 未设置 / 其他任何值 ⇒ 关（**认不出的值按默认** —— 与 `DALUO_SANDBOX_NETWORK` 同一条口径：
 *   拼错的值不该静默改变行为，只该保持默认）。
 *
 * 纯函数（只吃 env，不读 `process.env`）：判据可注入，不必真断电。
 */
export function 写后要fsync(env: Record<string, string | undefined>): boolean {
  const 原 = (env.DALUO_FSYNC ?? '').trim().toLowerCase()
  return 原 === '1' || 原 === 'true' || 原 === 'on'
}
