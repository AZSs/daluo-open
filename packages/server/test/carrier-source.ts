import { readFileSync } from 'node:fs'

/** 读一份 `packages/server/src` 下的源码（UTF-8）。 */
export function 源文件(name: string): string {
  return readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8')
}

/**
 * **载体实现**的源码拼接：`server.ts` 加上从它里面拆出去的实现模块。
 *
 * 为什么需要（2026-11 拆 `server.ts` 3848 → 750 行时立的口径）：一组判据钉的是「这条接线存在」
 * （端点表真的建了、按表派发、run 真的拿到技能、预算真的按模型算），但断言的**文本**会随着
 * **纯搬运**换文件。只读 `server.ts` 的话，搬走一条就变成**假红**；而真删掉一条仍然会红
 * ——那段字在拼接结果里只出现一次。
 *
 * 所以受检面**跟着代码走**，而不是把断言放宽到「哪儿有都行」：
 * 这一串文件就是「载体实现」的边界，**搬运时在这里加一行**（在同一刀里，与搬运动一起提交）。
 *
 * 不在这里列的：`session-routes.ts` 等「本来就独立的路由模块」——它们的判据在自己的测试里，
 * 拼进来会让「某个字出现在别处」替另一处漏接背书（本仓踩过：同文件别处会替漏接处背书）。
 */
export const 载体实现源 = (): string =>
  [
    'server.ts',
    'server-handle.ts',
    'chat-routes.ts',
    'tool-assembly.ts',
    'auth-routes.ts',
  ]
    .map(源文件)
    .join('\n')
