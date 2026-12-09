// How a service's run state and watchdog state read on screen; the server decides, this only renders
import type { RespawnState, ServiceView } from '../types';

export type Tone = 'success' | 'warning' | 'destructive' | 'info' | 'muted';

export interface StateView {
  tone: Tone;
  text: string;
  title?: string;
}

export function runStateView(svc: ServiceView): StateView {
  const run = svc.run;
  switch (run.state) {
    case 'running':
      return { tone: 'success', text: run.daemonized ? '运行中 (守护)' : '运行中', title: run.note };
    case 'failed':
      return { tone: 'destructive', text: '已退出', title: run.note };
    case 'stopped':
      return { tone: 'muted', text: '已停止', title: run.note };
    case 'degraded':
      return { tone: 'warning', text: '异常', title: run.note };
    default:
      return svc.online
        ? { tone: 'success', text: '在线 (未托管)', title: '不是面板启动的, 但端口在监听' }
        : { tone: 'muted', text: '离线 (未托管)', title: '面板从没启动过它' };
  }
}

export function healthView(svc: ServiceView): StateView {
  if (svc.online) return { tone: 'success', text: '在线' };
  if (svc.failCount > 0) return { tone: 'warning', text: `检查失败 ×${svc.failCount}` };
  return { tone: 'muted', text: '离线' };
}

export function respawnView(rs: RespawnState | undefined): StateView | null {
  if (!rs) return null;
  const now = Date.now();
  if (rs.disabledAt) {
    return {
      tone: 'destructive',
      text: '看护已停用',
      title: `${rs.disabledReason ?? '连续熔断后被自动停用'}; 修复后手动「启动」即可重新纳入看护`,
    };
  }
  if (rs.circuitOpenUntil && rs.circuitOpenUntil > now) {
    const sec = Math.ceil((rs.circuitOpenUntil - now) / 1000);
    return { tone: 'warning', text: `熔断 ${sec}s`, title: `已暂停自动重启; ${sec}s 后允许一次干净重试 (第 ${rs.circuitOpenCount} 次熔断)` };
  }
  if (rs.crashTimes.length > 0 && rs.enabled) {
    return { tone: 'warning', text: `看护中 · 崩${rs.crashTimes.length}`, title: `60s 窗口内已崩溃 ${rs.crashTimes.length} 次, 达到 3 次会熔断` };
  }
  if (rs.enabled) {
    return {
      tone: 'success',
      text: rs.autoRestarts > 0 ? `看护 · 已救 ${rs.autoRestarts} 次` : '看护已开',
      title: rs.note ?? '异常退出会被自动拉起; 1 分钟内连崩 3 次则熔断',
    };
  }
  return { tone: 'muted', text: '看护已关', title: rs.note ?? '崩溃不会被自动拉起' };
}

export const SOURCE_LABEL: Record<ServiceView['source'], string> = { ai: 'AI', manual: '手动', cli: 'CLI' };
