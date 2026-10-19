/**
 * CLI 版本号的**单一来源**：读本包 `package.json`（源码直跑与 bundle 产物都能对上）。
 *
 * 为什么单独一个文件：`mcp` 的 `serverInfo.version` 与 TUI 首屏落款都要报同一个版本号，
 * 各读一次 `package.json` 就是两份实现（且都带一套 try/catch 兜底）。
 */
import { readFileSync } from 'node:fs'

export function cliVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}
