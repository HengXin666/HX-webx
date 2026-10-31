#!/usr/bin/env node
/**
 * 报告本仓库与它的构建输入之间的漂移, 让"构建不可复现"在提交时暴露而不是在部署后暴露,
 *
 * 用法: node scripts/check-drift.mjs [--strict]
 *
 * 退出码: 0=无漂移 / 1=有漂移 / 2=用法错误
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const STRICT = process.argv.includes('--strict');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function readJson(rel) {
  return JSON.parse(
    execFileSync('node', ['-e', 'process.stdout.write(require("fs").readFileSync(process.argv[1],"utf8"))', resolve(REPO, rel)], {
      encoding: 'utf8',
    }),
  );
}

const findings = [];

function report(kind, detail, fix) {
  findings.push({ kind, detail, fix });
}

const root = readJson('package.json');
const webPkg = readJson('web/package.json');

for (const [name, spec] of Object.entries(webPkg.dependencies ?? {})) {
  if (!String(spec).startsWith('file:')) continue;
  const target = resolve(REPO, 'web', String(spec).slice('file:'.length));
  if (!existsSync(target)) {
    report('missing-input', `${name} 解析到 ${target}, 该路径不存在`, '把依赖目录放到该路径, 或改 web/package.json 的 file: 指向');
    continue;
  }
  if (!existsSync(resolve(target, '.git'))) {
    report('unversioned-input', `${name} 指向 ${target}, 那里没有 .git, 无法判断版本`, '让该目录成为 git 仓库, 或在构建里钉住它的提交');
    continue;
  }
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], target);
  const dirty = git(['status', '--porcelain'], target);
  let ahead = 0;
  let behind = 0;
  try {
    const counts = git(['rev-list', '--left-right', '--count', `origin/${branch}...${branch}`], target).split(/\s+/);
    behind = Number(counts[0]);
    ahead = Number(counts[1]);
  } catch {
    report('no-upstream', `${name} 的源 ${target} 没有 origin/${branch}`, '给它配远程并推送, 否则构建输入只存在于本机');
  }
  if (ahead > 0) report('unpushed-input', `${name} 的源领先 origin/${branch} ${ahead} 个提交`, `cd ${target} && git push`);
  if (behind > 0) report('stale-input', `${name} 的源落后 origin/${branch} ${behind} 个提交`, `cd ${target} && git pull`);
  if (dirty !== '') report('dirty-input', `${name} 的源有 ${dirty.split('\n').length} 个未提交改动`, `cd ${target} && git status`);
  console.log(`input ${name}: ${target} (${branch}, ahead=${ahead} behind=${behind})`);
}

try {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], REPO);
  const counts = git(['rev-list', '--left-right', '--count', `origin/${branch}...${branch}`], REPO).split(/\s+/);
  const behind = Number(counts[0]);
  const ahead = Number(counts[1]);
  if (ahead > 0) report('unpushed', `本仓库领先 origin/${branch} ${ahead} 个提交`, `git push origin ${branch}`);
  if (behind > 0) report('stale', `本仓库落后 origin/${branch} ${behind} 个提交`, `git pull --ff-only`);
} catch {
  report('no-upstream', '本仓库当前分支没有上游', 'git push -u origin <branch>');
}

if (findings.length === 0) {
  console.log('drift: 无漂移');
  process.exit(0);
}

console.error(`\ndrift: 发现 ${findings.length} 项`);
for (const f of findings) {
  console.error(`  [${f.kind}] ${f.detail}`);
  console.error(`      修法: ${f.fix}`);
}
process.exit(STRICT ? 1 : 0);
