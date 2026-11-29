# W-03 S1 修复轮复审（adv-s1b）

- 日期：2026-11-29；被审提交：`c37ee810`；审查者：claude-code `adv-s1b`（执行受限，静态推演）。
- 结论：**不能原样签收** —— 2 阻塞 + 14 非阻塞。

## 阻塞（已修）

1. **新文件并发创建仍双成功**：两边都没读过新路径 ⇒ 没有 `FileStamp` ⇒ 不注入期望指纹 ⇒
   锁内复核直接放行，A 的创建被 B 覆盖。修：`ExpectedWriteStamp` 增 `absent`，dispatch 对
   「gate 放行时磁盘不存在」的 write 路径注入 `{absent:true}`；锁内复核发现文件已出现即 error。
   判据：两 session 并发新建同一路径 ⇒ 恰好一个 error。
2. **edit/multiedit 的锁内复核无红测**：删掉两处 `校验写前指纹`，12 条仍全绿。修：直接给
   `editTool.run` / `multieditTool.run` 注入过期指纹的判据（删掉 call site 即红）+ `校验写前指纹`
   单元判据 + dispatch 对 edit/multiedit 的注入判据（证明不是只给 write_file 接线）。

## 非阻塞（处置）

- N1 提醒扫描「同 mtime 同 size 不同内容」漏报 → 已改为每轮都算 hash（本轮 bytes 已读，hash 近乎免费）。
- N2 自己写后丢 contentHash → `recordFileState` 写/编辑后也建内容基线；补「写后外部等长改写+mtime 回拨仍被 hash 拒」判据。
- N3 提醒刷新基线后 read 返回假「未变」stub → 刷新基线置 `dirty: true` 强制真读。
- N4 multiedit 相对路径使锁内复核 miss → 记边界（fail-closed：gate 的 read-first 会先拒）。
- N5 锁内 read→stat 的 TOCTOU → 记边界（同进程串行收窄；跨进程仍有窗口）。
- N6 `校验写前指纹` 的 `.catch` 吞非 ENOENT → 已改为只吞 ENOENT，其余上抛。
- N7 插件 `fileAccess` 写工具不会自动复核 → 记边界。
- N8 `__expectedFileStamps` 与模型参数共用命名空间 → 记为设计风险（有戳必覆盖，未找到可利用路径）。
- N9 锁内复核失败不标 dirty → 功能无洞（gate 维度会重查），文案已按「gate deny 标脏」限定。
- N10 multiedit 错误缺前缀 → 已补 `multiedit:`。
- 其余性能/精度项见原报告，未单独处理。
