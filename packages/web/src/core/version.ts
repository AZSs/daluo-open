// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `version-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 探针结果 → 变更条画不画、画哪种（对齐 dsh TextPreview 的 changed 条判定）：
 * same=磁盘上还是打开时那份；changed=换了新内容；gone=文件不在了（删/改名）；
 * unknown=探不到（**不吓人**——面板里那份仍是打开时读到的，探针失败不该谎报变更）。
 */
export function probeVerdict(status, version, loadedVersion) {
  if (status === 404) return 'gone'
  if (status !== 200 || typeof version !== 'number') return 'unknown'
  if (typeof loadedVersion !== 'number' || loadedVersion <= 0) return 'unknown'
  return version === loadedVersion ? 'same' : 'changed'
}
