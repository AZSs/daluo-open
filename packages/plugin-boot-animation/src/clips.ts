/**
 * 素材清单：用户素材目录里的视频 → `boot.json` 的 `clips`（`name` + 同源 `src`）。
 *
 * **为什么清单在宿主侧算**：页面脚本只能从同源 URL 拿数据（`packages/core/src/plugin/page.ts`
 * 的 `PluginPageRegistry`：`script` / `assets` / `json` 三条贡献），
 * 而「哪个目录、哪些文件、怎么编码」是宿主（有 fs 权限的那半）的事。页面拿到的
 * 永远是已经过扩展名白名单、排序、`disabledClips` 过滤的成品。
 *
 * 三条规则照抄 dsh 版的语义（上游 `entry.js:271-297` 的 `listClips`）：
 * 1. 只认 `.mp4/.webm/.m4v/.mov`（大小写不敏感）；
 * 2. **按文件名排序**（上游按 mtime 倒序；daluo 这版是新建的适配包，选择可预期的顺序——
 *    「最近播放」这种事由页面脚本的 sessionStorage 轮换负责，不靠目录顺序）；
 * 3. 目录不存在 / 不可读 **如实返回 error**，由插件在 `apply` 时告警并在设置行里写明路径——
 *    不静默变成「空池」。
 */
import { readdirSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { extname } from 'node:path'

/** dsh 版接受的视频容器（上游 `entry.js:57`）。 */
export const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.m4v', '.mov'] as const

const VIDEO_EXTENSION_SET: ReadonlySet<string> = new Set(VIDEO_EXTENSIONS)

/** 本包在页面侧接缝里的 id（`/plugin-assets/<id>/...`、`/plugin-data/<id>/...` 的 `<id>`）。 */
export const PLUGIN_ASSETS_ID = 'boot-animation'

/** 素材挂载的 mount 名（`GET /plugin-assets/boot-animation/clips/<file>`）。 */
export const CLIPS_MOUNT = 'clips'

/** 页面脚本所在挂载的 mount 名（与素材分开：脚本目录是本包源码，素材是用户目录）。 */
export const PLUGIN_MOUNT = 'plugin'

/** 本包全部页面侧资源的同源前缀（脚本与素材共用）。 */
export const ASSETS_PREFIX = `/plugin-assets/${PLUGIN_ASSETS_ID}`

/** 素材 URL 前缀（页面脚本与 boot.json 共用这一个来源，别在两处拼路径）。 */
export const CLIPS_URL_PREFIX = `${ASSETS_PREFIX}/${CLIPS_MOUNT}`

/** boot.json 的端点名（`GET /plugin-data/boot-animation/boot.json`）。 */
export const BOOT_JSON_NAME = 'boot.json'

/** 一条清单项（页面脚本的输入形状）。 */
export interface ClipEntry {
  name: string
  src: string
}

/** 列目录的结果：`error` 有值 = 目录不可用（不是「空目录」）。 */
export interface ClipsListing {
  names: string[]
  error?: string
}

/** 是否是受支持的视频文件名（隐藏文件/没有扩展名都不算）。 */
export function isVideoFile(name: string): boolean {
  if (name.startsWith('.')) return false
  return VIDEO_EXTENSION_SET.has(extname(name).toLowerCase())
}

/** 一条素材的同源 URL（文件名做 `encodeURIComponent`——中文/空格/# 都不能破坏路径）。 */
export function clipSrc(name: string): string {
  return `${CLIPS_URL_PREFIX}/${encodeURIComponent(name)}`
}

/**
 * 列素材目录。
 *
 * 只收**普通文件**（子目录 `originals/`、`.faststart-work/` 不进池），按文件名排序。
 * 目录不存在 → `素材目录不存在：<dir>`；其它读取失败（ENOTDIR/EACCES…）→
 * `素材目录不可读：<dir>（<code>）`。**空目录是合法状态**（`names: []`、无 error）。
 */
export function listClips(dir: string): ClipsListing {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { names: [], error: `素材目录不存在：${dir}` }
    return { names: [], error: `素材目录不可读：${dir}（${code ?? String(error)}）` }
  }
  const names = entries
    .filter((entry) => entry.isFile() && isVideoFile(entry.name))
    .map((entry) => entry.name)
    .sort()
  return { names }
}

/**
 * `boot.json` 的 `clips`：扩展名过滤 + 文件名排序 + 排除被用户关掉的片子。
 *
 * **被关掉的整条不出现**（而不是带 `enabled:false` 标记）：清单只有一个消费者（页面脚本），
 * 让宿主算好「能播的集合」比让页面再实现一遍过滤规则更少一处漂移。
 */
export function buildManifest(dir: string, disabledClips: readonly string[]): ClipEntry[] {
  const disabled = new Set(disabledClips)
  return listClips(dir)
    .names.filter((name) => !disabled.has(name))
    .map((name) => ({ name, src: clipSrc(name) }))
}
