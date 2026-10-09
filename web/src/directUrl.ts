/**
 * 服务「自己的」网页地址 —— 也就是不经面板代理、直接敲进浏览器的那个地址。
 *
 * 判据为什么集中在这一个文件（2026-10-09 抽出）: 服务组里的成员条项也要能打开
 * 服务自己的网页, 如果那里再抄一遍拼接逻辑, 两处的 host 归一规则迟早不同步,
 * 表现就是「卡片上点得开、组里点不开」。这类同一事实的判据散落两处的坑, 本仓库栽过。
 *
 * 为什么 host 要归一成 localhost（用户 2026-10-05 实测）: 注册项习惯写 127.0.0.1,
 * 而 Vite dev server 默认只监听 [::1], 于是拼出的 http://127.0.0.1:28218/ 连不上
 * （000）, http://localhost:28218/ 通（200）。localhost 让浏览器自己按双栈回退,
 * 对「只监听 v4」与「只监听 v6」都对; 顺带避免 ::1 拼出 http://::1:28218/
 * 这种非法 URL（IPv6 要加方括号）。
 *
 * 决策与实测见 .agents/notes/implemented/bug-fix/2026-10-05-open-must-target-direct-url.md
 */
import type { RegisteredService } from './types';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** 只需要这 4 个字段, 所以入参收窄成 Pick —— 组成员视图也够得着。 */
export type UrlParts = Pick<RegisteredService, 'protocol' | 'host' | 'port' | 'path'>;

export function serviceDirectUrl(svc: UrlParts): string {
  const host = LOOPBACK_HOSTS.has(svc.host) ? 'localhost' : svc.host;
  const basePath = svc.path && svc.path !== '/' ? svc.path : '';
  return svc.protocol + '://' + host + ':' + svc.port + basePath + '/';
}
