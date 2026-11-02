import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

/**
 * 浏览器半的**契约判据**（它是纯文本资产：宿主原样 `GET /plugin-assets/.../boot-screen.js`，
 * 不做构建，所以「能不能解析」「字符串对不对」只能在这一层验）。
 *
 * 三条：
 * 1. `new Function(text)` 可解析（没有打包/语法错误，浏览器里能执行）；
 * 2. daluo 页面契约齐全（`daluo:page-ready`、`__DALUO_PAGE_READY__`、boot.json 同源 URL、全局名）；
 * 3. dsh 专属面**不许回来**（进度弧 / 配置全局变量 / 预览 / 设置卡片命名空间）——
 *    这些是移植时删掉的东西，删掉又混回来 = 页面拿 dsh 的旧契约去读 daluo 的页面。
 */

const sourceUrl = new URL('../src/client/boot-screen.js', import.meta.url)

async function source(): Promise<string> {
  return readFile(sourceUrl, 'utf8')
}

describe('boot-screen.js：可解析的普通脚本', () => {
  it('new Function(text) 不抛（语法可解析）；不是 module（没有 import/export 语句）', async () => {
    const text = await source()
    expect(text.length).toBeGreaterThan(1000)
    expect(() => new Function(text)).not.toThrow()
    expect(text).not.toMatch(/^\s*import\s/m)
    expect(text).not.toMatch(/^\s*export\s/m)
  })

  it('保留浏览器脚本的写法（IIFE + use strict + eslint-disable），不是被重写成别的形态', async () => {
    const text = await source()
    expect(text).toContain('/* eslint-disable */')
    expect(text).toContain("'use strict'")
    expect(text).toContain('var ')
    expect(text).not.toContain('=>') // 上游是 var/function 风格；本文件保持一致
  })
})

describe('boot-screen.js：daluo 页面契约', () => {
  it('交棒信号 = daluo:page-ready 事件（另有 __DALUO_PAGE_READY__ 迟到补丁）', async () => {
    const text = await source()
    expect(text).toContain("'daluo:page-ready'")
    expect(text).toContain('addEventListener')
    expect(text).toContain('__DALUO_PAGE_READY__')
    expect(text).not.toContain('clientReady') // dsh 版的交棒函数名不许带过来
  })

  it('配置来源 = 同源 boot.json，且带 no-store（清单/设置是活的）', async () => {
    const text = await source()
    expect(text).toContain('/plugin-data/boot-animation/boot.json')
    expect(text).toContain("cache: 'no-store'")
    expect(text).toContain('clips')
    expect(text).toContain('settings')
  })

  it('全局诊断名 = __DALUO_BOOT_ANIM__', async () => {
    const text = await source()
    expect(text).toContain('__DALUO_BOOT_ANIM__')
  })

  it('兜底上界齐全：15s 提示 + 45s 自动放行 + 3s 清单放弃 + 未知时长 20s + 首帧 6s', async () => {
    const text = await source()
    expect(text).toContain('HOLD_MS = 15000')
    expect(text).toContain('READY_GIVE_UP_MS = 45000')
    expect(text).toContain('FETCH_GIVE_UP_MS = 3000')
    expect(text).toContain('ENDLESS_MS = 20000')
    expect(text).toContain('FIRST_FRAME_MS = 6000')
  })
})

describe('boot-screen.js：保留的语义面（移植时必须原样在）', () => {
  it('覆盖层 DOM/CSS、三种进入方式、声音与点击进入、提示开关、状态属性', async () => {
    const text = await source()
    for (const marker of [
      '.dlba',
      'data-state',
      'data-hint',
      'data-attention',
      "'tail'",
      "'end'",
      "'click'",
      'CLICK_TO_ENTER',
      'SHOW_HINT',
      'SOUND_ON',
      'audioRetry',
      'fadeOutClipAudio',
      'whenFramePresents',
      'startClip',
      'TAIL_MIN_MS',
      'AUDIO_GRACE_MS',
      'STALL_LIMIT_MS',
      'daluo-boot-animation:recent',
      'wireRoot',
      'pointerdown',
      'keydown',
      'Escape',
      'toggleSound',
      'ENDLESS_MS',
      'FIRST_FRAME_MS',
    ]) {
      expect(text, `缺少保留语义的标记：${marker}`).toContain(marker)
    }
  })

  it('MIT 头注 + 上游溯源（移植不是洗稿：版权与来源都在文件头）', async () => {
    const text = await source()
    expect(text).toContain('MIT License')
    expect(text).toContain('dsh-boot-animation')
    expect(text).toContain('Copyright (c) 2026 dsh-boot-animation contributors')
  })
})

describe('boot-screen.js：dsh 专属面已去掉（删掉的不许混回来）', () => {
  it('★ 没有 dsh 的配置全局变量 / 进度弧 / 启动页观测 / 预览 / 设置卡片命名空间', async () => {
    const text = await source()
    for (const marker of [
      '__DSH_BOOT_ANIM_CFG__',
      '__DSH_BOOT_ANIM__',
      '--dsh-boot-arc',
      'data-dsh-boot',
      'data-dsh-boot-spinner',
      'namespace.preview',
      'previewName',
      'SETTINGS_NAMESPACE',
      '?dshbootdiag=1',
    ]) {
      expect(text, `dsh 专属标记又回来了：${marker}`).not.toContain(marker)
    }
  })

  it('不加载外部资源、不写内联事件属性（同源 + CSP `script-src \'self\'`）', async () => {
    const text = await source()
    expect(text).not.toMatch(/https?:\/\//)
    expect(text).not.toMatch(/\son[a-z]+=/)
    expect(text).not.toMatch(/new WebSocket|new EventSource/)
  })
})
