// Health buckets of a service: mutually exclusive and exhaustive, so the five counts always add up to the registry size
import type { ServiceView } from '../types';

export type Bucket = 'online' | 'healing' | 'dead' | 'idle' | 'unmanaged';

export const BUCKETS: { key: Bucket; label: string; hint: string; tone: 'success' | 'info' | 'destructive' | 'muted' }[] = [
  { key: 'online', label: '运行中', hint: '在线且由面板托管, 或未托管但在监听', tone: 'success' },
  { key: 'healing', label: '正在自愈', hint: '已退出, 看护会在数秒内自动拉起', tone: 'info' },
  { key: 'dead', label: '已退出', hint: '已退出且没有任何机制会恢复它, 需要处理', tone: 'destructive' },
  { key: 'idle', label: '已停止', hint: '面板托管, 当前处于停止状态', tone: 'muted' },
  { key: 'unmanaged', label: '未托管', hint: '注册了但面板从没启动过 (手起或已挂)', tone: 'muted' },
];

// Self-healing needs the watchdog on, not given up, not cooling down, and to have seen the service running in this process;
// a failed record from before a panel restart is never restarted, so it is not healing
export function isSelfHealing(svc: ServiceView): boolean {
  const rs = svc.run.respawn;
  if (!rs || !rs.enabled || rs.disabledAt) return false;
  if (rs.circuitOpenUntil && rs.circuitOpenUntil > Date.now()) return false;
  return Boolean(rs.seenRunning);
}

export function bucketOf(s: ServiceView): Bucket {
  if (s.run.state === 'failed') return isSelfHealing(s) ? 'healing' : 'dead';
  if (s.run.state === 'unmanaged') return s.online ? 'online' : 'unmanaged';
  return s.online && s.run.state === 'running' ? 'online' : 'idle';
}

export function breakdown(services: ServiceView[]): Record<Bucket, number> & { total: number } {
  const b = { online: 0, healing: 0, dead: 0, idle: 0, unmanaged: 0, total: services.length };
  for (const s of services) b[bucketOf(s)] += 1;
  return b;
}

// Configured to start but never started by the panel: an opportunity, kept out of the to-do list
export function adoptable(services: ServiceView[]): ServiceView[] {
  return services.filter((s) => !s.run.managed && Boolean(s.startCommand?.trim()) && Boolean(s.workdir?.trim()));
}
