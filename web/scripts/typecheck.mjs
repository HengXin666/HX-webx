#!/usr/bin/env node
/**
 * 类型检查 —— 只对本项目代码判定成败。
 *
 * ## 为什么要过滤库的错误（2026-10-05）
 *
 * `@hx/ui` 的 `types` 指向**原始 .tsx 源码**（无 dist、无 .d.ts）, 于是 tsc 会
 * 钻进库内部类型检查它。而库自己的 tsconfig 是 `strict: false`, 本项目是
 * `strict: true` + `noUnusedLocals` —— 同一份源码按更严的规则复检, 必然报一堆
 * "库自己都不认为是错的"错误（实测 54 条, 全是库内的隐式 any / 未用变量）。
 *
 * 这**不是**本项目的错误, 但它会淹没本项目自己的错误 —— 那才是最危险的:
 * 54 条噪声里夹着 1 条真错, 没人看得见。
 *
 * ## 为什么是"过滤"而不是"放宽本项目规则"
 *
 * 放宽 `strict` / `noUnusedLocals` 会让**本项目的**代码也失去检查 —— 那是拿
 * 自己的质量换别人的整洁, 方向反了。这里只把库路径的行剔掉:
 * 本项目自己的类型错误仍然**一条都不放过**, 有则退出码非零。
 *
 * 库侧的正解是它发布编译产物（dist + .d.ts）; 在那之前, 三个消费者
 * (gh-pool / ps-pool / hx-webx) 都受同一影响, 属共享资产的既有状况。
 */
import { spawnSync } from 'node:child_process';

const LIB_MARKER = 'HXLoLis/components/HX-UI';

const r = spawnSync('npx', ['tsc', '-b', '--noEmit', '--pretty', 'false'], {
  encoding: 'utf-8',
  shell: false,
});

const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
const lines = out.split('\n').filter(Boolean);
// 只认**带错误码**的行（`error TSxxxx`）。tsc 的错误消息会折行,
//    续行**不带文件路径也不带错误码** —— 早先按"不含库路径"过滤时,
//    库错误的续行会被误判成本项目的错误（实测虚报 2 条, 白查一轮）。
const errLines = lines.filter((l) => /error TS\d+/.test(l));
const mine = errLines.filter((l) => !l.includes(LIB_MARKER));
const lib = errLines.filter((l) => l.includes(LIB_MARKER));

if (mine.length > 0) {
  console.error('本项目类型错误:');
  for (const l of mine) console.error('  ' + l);
  console.error(`\n（另有 ${lib.length} 条来自 @hx/ui 库源码, 已忽略 —— 见本脚本文件头）`);
  process.exit(1);
}

console.log(
  `typecheck: 本项目零错误${lib.length > 0 ? `（忽略了 ${lib.length} 条来自 @hx/ui 库源码的告警）` : ''}`,
);
