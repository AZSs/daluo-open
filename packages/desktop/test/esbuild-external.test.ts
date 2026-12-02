import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * **esbuild 必须留在桌面宿主 bundle 之外**（对抗审查 P0-1，实测）。
 *
 * esbuild 的 JS API 不能被打包：CJS 里有 `require("fs")`，内联进 ESM 的 `host.mjs` 后一 import
 * 就报 `Dynamic require of "fs" is not supported`，桌面 app 起不来。修法是 external + 把
 * `node_modules/esbuild` 与平台包复制到 `dist/node_modules/`。
 *
 * 这条判据是源码级的：`desktop:build` 不在 `check` 里（要起 Electron），但「外部清单里有没有
 * esbuild」能机检——删掉那一项，这条红。
 */
describe('桌面宿主 bundle 的外部依赖', () => {
  it('★ esbuild 与 @esbuild/* 在 external 清单里', () => {
    const src = readFileSync(new URL('../../../scripts/build-desktop.ts', import.meta.url), 'utf8')
    const 行 = src.split('\n').find((l) => l.includes('const 外部 ='))
    expect(行, '要找到外部依赖清单').toBeDefined()
    expect(行 ?? '').toContain("'esbuild'")
    expect(行 ?? '').toContain("'@esbuild/*'")
  })

  it('★ 构建会把 esbuild 与平台包复制进 dist/node_modules', () => {
    const src = readFileSync(new URL('../../../scripts/build-desktop.ts', import.meta.url), 'utf8')
    expect(src).toContain("join(产物, 'node_modules'")
    expect(src).toContain('@esbuild/')
  })
})
