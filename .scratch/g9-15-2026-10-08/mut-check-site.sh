#!/bin/bash
# 变异验证：check:site 的两条「引用不在基准」自测是否有牙。
set -u
cd /Users/zhangzhi/Documents/myproject/daluo
F=scripts/check-docs-site.ts
cp "$F" /tmp/cds.bak
ANCHOR='if (pageCommit === undefined || pool.length === 0 || pool.some(在基准里)) return'

run() {
  npm run -s check:site >/tmp/cds.out 2>&1
  local code=$?
  echo "   退出码=$code"
  grep -E "闸自测失败|闸自测通过|站点自检" /tmp/cds.out | head -3 | sed 's/^/   /'
}

mut() {
  node -e '
    const fs=require("fs");
    const s=fs.readFileSync(process.argv[1],"utf8");
    const n=s.split(process.argv[2]).length-1;
    if(n!==1){console.error("锚点命中 "+n+" 次（应为 1）");process.exit(3)}
    fs.writeFileSync(process.argv[1], s.replace(process.argv[2], process.argv[3]));
  ' "$F" "$ANCHOR" "$1" || { echo "   锚点异常，中止"; cp /tmp/cds.bak "$F"; exit 1; }
}

echo "== 0 号基线（未变异）=="
run
echo "== 变异 A：去掉「任一条候选成立即通过」⇒ ⑤ 裸引用误报 应红 =="
mut 'if (pageCommit === undefined || pool.length === 0) return'
run
cp /tmp/cds.bak "$F"
echo "== 变异 B：报缺基准 永不报 ⇒ ④ 引用不在基准 必报 应红 =="
mut 'if (true) return'
run
cp /tmp/cds.bak "$F"
echo "== 还原后复跑（应绿）=="
run
