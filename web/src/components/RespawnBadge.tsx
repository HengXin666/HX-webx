import type { RespawnState } from '../types';

/**
 * 崩溃看护徽章 —— 卡片/组卡片/运维页共用的唯一一处渲染。
 *
 * 为什么做成组件而不是每处各写一段：看护有三种"需要被看见"的态
 * （开着的 / 熔断冷却中的 / 被自动停用的），三处的判据必须是同一份 ——
 * 在服务卡上说"看护已开"、在运维页说"已停用"，用户就再也不会信这个面板。
 * 判据**只在服务端**（supervisor.ts），这里只负责读状态、选样式。
 */
export function respawnView(rs: RespawnState | undefined): {
  cls: string;
  text: string;
  title: string;
} | null {
  if (!rs) return null;

  const now = Date.now();
  if (rs.disabledAt) {
    return {
      cls: 'badge-watchdog badge-watchdog-fatal',
      text: '看护已停用',
      title: `${rs.disabledReason ?? '连续熔断后被自动停用'}；修复后手动「启动」即可重新纳入看护`,
    };
  }
  if (rs.circuitOpenUntil && rs.circuitOpenUntil > now) {
    const sec = Math.ceil((rs.circuitOpenUntil - now) / 1000);
    return {
      cls: 'badge-watchdog badge-watchdog-circuit',
      text: `熔断 ${sec}s`,
      title: `崩溃次数超阈值，已暂停自动重启；${sec}s 后允许一次干净重试（第 ${rs.circuitOpenCount} 次熔断）`,
    };
  }
  if (rs.crashTimes.length > 0 && rs.enabled) {
    return {
      cls: 'badge-watchdog badge-watchdog-flaky',
      text: `看护中 · 崩${rs.crashTimes.length}`,
      title: `已崩溃 ${rs.crashTimes.length} 次（60s 窗口内），达到 3 次会熔断`,
    };
  }
  if (rs.enabled) {
    return {
      cls: 'badge-watchdog badge-watchdog-on',
      text: rs.autoRestarts > 0 ? `看护 · 已救${rs.autoRestarts}次` : '看护已开',
      title: rs.note ?? '异常退出会被自动拉起；1 分钟内连崩 3 次则熔断并停用',
    };
  }
  return { cls: 'badge-watchdog badge-watchdog-off', text: '看护已关', title: rs.note ?? '崩溃不会被自动拉起' };
}

export function RespawnBadge({ state }: { state: RespawnState | undefined }) {
  const view = respawnView(state);
  if (!view) return null;
  return (
    <span className={`badge ${view.cls}`} title={view.title}>
      {view.text}
    </span>
  );
}

/** 看护当前是否处于"需要人管"的状态（卡片高亮、运维页排序用） */
export function respawnNeedsAttention(rs: RespawnState | undefined): boolean {
  if (!rs) return false;
  if (rs.disabledAt) return true;
  if (rs.circuitOpenUntil && rs.circuitOpenUntil > Date.now()) return true;
  return false;
}
