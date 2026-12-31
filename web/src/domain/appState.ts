// Launcher state to words, tone and the one action a tile offers first
import type { AppState, AppView, Origin } from '../appTypes';
import type { StateView, Tone } from './runState';

const STATE: Record<AppState, { text: string; tone: Tone }> = {
  running: { text: '运行中', tone: 'success' },
  starting: { text: '启动中', tone: 'warning' },
  restarting: { text: '重启中', tone: 'warning' },
  stopping: { text: '停止中', tone: 'warning' },
  failed: { text: '已失败', tone: 'destructive' },
  stopped: { text: '未运行', tone: 'muted' },
};

const ORIGIN: Record<Origin, string> = {
  launcher: '由启动器托管',
  unit: '由已装的 systemd 单元托管',
  menu: '从开始菜单启动, 启动器只观察',
  legacy: '旧版面板启动, 下次重启后由启动器托管',
};

export function appStateView(app: AppView): StateView {
  const s = STATE[app.state];
  const parts = [app.origin ? ORIGIN[app.origin] : null, app.lastError ? `上次操作失败: ${app.lastError}` : null].filter(Boolean);
  return { text: s.text, tone: s.tone, title: parts.length ? parts.join('\n') : undefined };
}

export const isBusy = (s: AppState) => s === 'starting' || s === 'stopping' || s === 'restarting';
export const isLive = (s: AppState) => s === 'running' || isBusy(s);

export type Primary = { kind: 'start'; label: string } | { kind: 'open'; url: string } | { kind: 'running' } | { kind: 'busy'; label: string };

export function primaryOf(app: AppView): Primary {
  if (isBusy(app.state)) return { kind: 'busy', label: STATE[app.state].text };
  if (app.state === 'running') return app.url ? { kind: 'open', url: app.url } : { kind: 'running' };
  return { kind: 'start', label: app.state === 'failed' ? '重新启动' : '启动' };
}

export function matchesApp(app: AppView, q: string): boolean {
  if (!q) return true;
  return [app.title, app.id, app.desktopId ?? '', ...app.units].some((s) => s.toLowerCase().includes(q));
}

export function fmtCpu(pct: number | null): string | null {
  if (pct === null) return null;
  return pct < 0.1 ? '<0.1%' : `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
}
