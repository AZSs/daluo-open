/**
 * 沙箱出网开关（`spec/sandbox.md` 演进「默认放行，`DALUO_SANDBOX_NETWORK=0` 关闭」）。
 *
 * 2026-11-27 用户拍板翻默认值：daluo 执行命令时要能联网（连 MySQL、`npm install` 等）。
 * 语义：
 * - **未设置 / `1` / `true` ⇒ 放行**（保留变量名，兼容已有的 `=1` 用法）；
 * - `0` / `false` / `off` ⇒ 禁网（大小写、空白宽容）；
 * - 认不出的值按默认（放行）——**不静默把网关掉**：用户写了个拼错的值，应当保持他以为的默认，
 *   而不是让 `npm install` 莫名其妙失败（真运行里这种「静默失效」最难查）。
 *
 * 纯函数（只吃 env、不读 `process.env`）：判据可注入，也不必起沙箱。
 */
export function 沙箱出网开(env: Record<string, string | undefined>): boolean {
  const 原 = (env.DALUO_SANDBOX_NETWORK ?? '').trim().toLowerCase()
  if (原 === '0' || 原 === 'false' || 原 === 'off') return false
  return true
}
