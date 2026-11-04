/**
 * 「测试」按钮的结果文案（用户 2026-11-04 反馈：「我点的是测试，那就应该是测试是否联通，而不是获取模型」）。
 *
 * 为什么要单独一个纯函数：这条文案曾经把 `models`（**名字数组**）当数字拼进 `${String(结果.models)} 个模型`，
 * 于是点「测试」会在行内铺出几百个模型名——看起来像「测试 = 拉清单」。文案与语义要能单测、
 * 且**不出现模型清单**（清单归「获取模型」按钮，见 `SettingsPage` 的 选择器）。
 *
 * 判定口径：
 * - 「连通」= 最小补全真的出话（`completionOk`）。这是 `spec/provider-probe.md` 的结论：
 *   只列得出模型不算通，所以清单状态只是**附注**，不是主判定。
 * - 清单拉不到（`modelsOk === false`）单独说明——有些本地端点没有 `/models` 目录，能出话就是能用。
 */
import type { ProviderTestResult } from './api.ts'

export function 测试文案(r: ProviderTestResult): string {
  const 补全 = r.completionOk === true
    ? `补全 ✓${r.probedModel === undefined ? '' : `（${r.probedModel}）`}`
    : '补全未测通'
  // 清单只在**没拉到**时才提一句（有些本地端点没有 /models 目录，能出话就算连通）——
  // 拉到了也不必报，那是「获取模型」的活，测试页不展示清单。
  const 清单 = r.modelsOk === true ? '' : ' · 清单未拉到'
  const 原因们 = [...(r.errors ?? [])]
  if (原因们.length === 0 && r.error !== undefined && r.error !== '') 原因们.push(r.error)
  const 原因 = 原因们.length === 0 ? '' : ` · ${原因们.join('；')}`
  const 首 = r.completionOk === true ? `连通 ✓ ${String(r.ms)}ms` : '不通'
  return `${首} · ${补全}${清单}${原因}`
}
