import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/server/src/ui.ts'
let s = readFileSync(p, 'utf8')
const 锚 = '#model{max-width:220px;height:28px'
const at = s.indexOf(锚)
if (at < 0) { console.error('没找到 #model 规则'); process.exit(3) }
// 找到这条规则的结尾（分号后换行）
const 行尾 = s.indexOf('\n', at)
const 旧规则 = s.slice(at, 行尾)
const 新规则 = `/* 模型座位（自绘，2026-09-19 用户实测「样式不行」驱动）：原生 <select> 在 200+ 项时是一长条
   系统平列表——没有分组标题、没有搜索、宽度也由系统定。改成按钮 + 浮动面板，形态对齐 dsh 的
   ModelSelect（根 pane 是「标签 + 当前值 + ›」的行，模型 pane 是分组列表），并加一个**过滤框**
   （dsh 的目录只有几个模型、用不着；我们两条提供方就 210 个，没有搜索没法用）。 */
.modelseat{display:inline-flex;align-items:center;gap:2px;max-width:260px;height:28px;padding:0 6px 0 8px;border:none;border-radius:8px;background-color:transparent;color:var(--daluo-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;overflow:hidden}
.modelseat:hover:not(:disabled){background-color:var(--daluo-alias-interactive-bg-hover)}
.modelseat:disabled{opacity:.5;cursor:default}
.modelseat .mslabel{overflow:hidden;text-overflow:ellipsis}
.modelseat .mscaret{flex:none;color:var(--daluo-alias-label-tertiary);font-size:11px}
/* 面板：fixed + 向上开（与权限档芯片同一个 .menu 语言）。宽度钉住，别让长模型名把面板拉宽。 */
.modelmenu{position:fixed;z-index:14;display:flex;flex-direction:column;width:320px;max-height:min(420px,calc(var(--ui-vh) * 0.6));padding:4px;background:var(--daluo-specific-menu);border:0.5px solid var(--daluo-alias-border-l3);border-radius:10px;box-shadow:var(--daluo-elevation-prominent);overflow:hidden}
.modelmenu[hidden]{display:none}
/* 根 pane 的行（dsh .cell）：标签左、当前值右、再一枚 › */
.mmcell{display:flex;align-items:center;gap:8px;width:100%;height:34px;padding:0 8px;border:0;border-radius:7px;background:none;color:var(--daluo-alias-label-primary);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.mmcell:hover{background:var(--daluo-alias-interactive-bg-hover)}
.mmcell .mmlabel{flex:none;color:var(--daluo-alias-label-secondary)}
.mmcell .mmvalue{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--daluo-alias-label-primary)}
.mmcell .mmchev{flex:none;color:var(--daluo-alias-label-tertiary);font-size:11px}
/* 模型 pane：搜索 + 分组 + 行 */
.mmsearch{flex:none;margin:2px 2px 4px;padding:5px 8px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:7px;background:var(--daluo-alias-bg-base);color:var(--daluo-alias-label-primary);font:inherit;font-size:13px;outline:none}
.mmsearch::placeholder{color:var(--daluo-alias-label-tertiary)}
.mmlist{flex:1;min-height:0;overflow-y:auto}
.mmhead{display:flex;align-items:center;gap:6px;padding:6px 8px 2px;color:var(--daluo-alias-label-tertiary);font-size:11px;line-height:16px}
.mmhead .mmpv{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mmrow{display:flex;align-items:center;gap:8px;width:100%;height:30px;padding:0 8px;border:0;border-radius:7px;background:none;color:var(--daluo-alias-label-primary);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.mmrow:hover{background:var(--daluo-alias-interactive-bg-hover)}
.mmrow .mmname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mmrow .mmbadge{flex:none;padding:0 5px;border:0.5px solid var(--daluo-alias-border-l1);border-radius:5px;font-size:11px;line-height:17px;color:var(--daluo-alias-label-tertiary)}
.mmrow .mmcheck{flex:none;width:12px;color:var(--daluo-alias-link)}
.mmempty{padding:8px;color:var(--daluo-alias-label-tertiary);font-size:12px}
/* 逐条提供方的失败如实摆在这儿（dsh 的 warning 行同款）——一行说清哪条探不到、原话是什么 */
.mmwarn{display:flex;gap:6px;margin:2px 2px 4px;padding:6px 8px;border-radius:7px;background:var(--daluo-alias-state-warn-tertiary);color:var(--daluo-alias-state-warn-primary);font-size:12px;line-height:17px}
.mmwarn span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}`
writeFileSync(p, s.slice(0, at) + 新规则 + s.slice(行尾))
console.log('已写入自绘菜单的 CSS')
