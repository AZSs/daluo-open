# 0066 — cosmokit clone 丢失 TypedArray/DataView 视图语义

> 冻结于 2026-12-11。GitHub #113：`clone(new Uint8Array(buffer, 2, 3))` 返回 ArrayBuffer，
> DataView/Int16Array 等也全部丢失构造器、byteOffset、length 与视图方法。

## Executive summary

`clone()` 的 `ArrayBuffer.isView` 分支只把视图覆盖的字节 slice 成 ArrayBuffer。内容没丢，但视图语义
全丢。修复是克隆完整 backing buffer，再用原构造器按原 byteOffset/length 重建视图；DataView、Buffer、
SharedArrayBuffer 分别保留。

## Impact

- 影响面：配置、协议、工具层之间传递二进制视图时的克隆。
- 严重度：中高（克隆结果类型改变，运行时分支/API 契约被破坏，且直接可复现）。
- 未波及：ArrayBuffer 自身克隆、Date/RegExp/普通对象/数组/循环引用路径。

## Timeline

- 2026-12-10：GitHub #113 报告所有 view 被克隆成 ArrayBuffer。 [证据: file packages/cosmokit/test/types.test.ts:8]
- 2026-12-11：定位 view 分支只 slice byteLength。 [证据: file packages/cosmokit/src/types.ts:102]
- 2026-12-11：改为完整 buffer + 原构造器重建视图。 [证据: file packages/cosmokit/src/types.ts:102]
- 2026-12-11：TypedArray/DataView/Buffer/SAB 判据 5/5 绿。 [证据: file packages/cosmokit/test/types.test.ts:8]

## Root cause

**共因：把“复制字节”当成“克隆视图”。** 视图 = buffer + offset + length + 构造器；只 slice 字节范围
只能得到内容，不能得到类型和坐标。分支按 `isView` 命中却返回非视图值，直接违背 clone 的 prototype 承诺。

为什么此前没抓到：cosmokit 是 vendor 包，没有本仓测试目录；此前只有运行时 smoke，不覆盖二进制视图。

## Guardrails added

- 克隆完整 backing buffer，保持视图的 byteOffset/length（DataView 为 byteLength）。
- 保留 Uint8/Int16/Float64/Clamped/BigInt 构造器与值。
- Node Buffer 用非弃用的 `Buffer.from(buffer, offset, length)`，保留类型/偏移/长度。
- SharedArrayBuffer 视图保留 SAB 类型与独立性；ArrayBuffer 原路径回归。
- 每例断言 `copy.buffer !== source.buffer`，防止返回同一 backing buffer。
- README 记录 fork 语义；TODO `U-89` 与本文留档。

## Lessons

1. **二进制视图不是字节数组**：类型、offset、length 都是语义。
2. **克隆要复制完整 backing buffer**，否则无法保留原 byteOffset。
3. **DataView 与 TypedArray 构造参数不同**，必须分路。
4. **vendor 代码也要有本仓判据**，smoke 覆盖不到类型语义。
