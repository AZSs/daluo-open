// 伪句柄：验证「字节推进 vs 码元切片」的混用
const 数据 = '中A' // 码元 2、UTF-8 字节 4
let 已写 = 0
const 写 = []
while (已写 < 数据.length) {
  const 切片 = 数据.slice(已写)
  // 模拟 OS：只落 3 字节（正好是「中」）
  const 落 = Buffer.from(切片, 'utf8').subarray(0, 3)
  写.push(落.length)
  已写 += 落.length
  if (已写 >= 数据.length) break
}
console.log('数据', JSON.stringify(数据), '码元', 数据.length, '字节', Buffer.byteLength(数据))
console.log('每次落字节', 写, '首轮已写=', 写[0], '⇒ 循环条件', 写[0]! >= 数据.length ? '判为写完（"A" 从未写出）' : '继续')
