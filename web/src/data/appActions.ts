// Launcher mutations: success shows as the tile's own state change, only failures toast
import type { AppView, CheckResult, UpdateResult } from '../appTypes';
import { toast } from 'sonner';
import { enc, send } from './api';
import { run } from './actions';

const KEYS = ['apps', 'appsScan'];

export type AppAction = 'start' | 'stop' | 'restart';

export const appAction = (id: string, action: AppAction) =>
  run(() => send<AppView>('POST', `/api/apps/${enc(id)}/${action}`), { start: '启动失败', stop: '停止失败', restart: '重启失败' }[action], KEYS);

export const setPinned = (id: string, pinned: boolean) => run(() => send('PUT', `/api/apps/${enc(id)}`, { pinned }), '置顶失败', KEYS);

export const removeApp = (id: string) => run(() => send('DELETE', `/api/apps/${enc(id)}`), '移除失败', KEYS);

// App manager: register a scan candidate, check and install releases, move what the tidy report lists to the home trash

export const registerCandidate = (key: string, id?: string) =>
  run(async () => {
    const r = await send<{ app: { id: string; version?: string }; notes: string[] }>('POST', '/api/apps/register', { key, id });
    toast.success(`已登记 ${r.app.id}`, { description: r.notes.join('\n') || (r.app.version ? `版本 ${r.app.version}` : undefined) });
  }, '登记失败', KEYS);

export const checkApp = (id: string) =>
  run(async () => {
    const r = await send<CheckResult>('POST', `/api/apps/${enc(id)}/check`, {});
    toast.info(r.newer ? `${id} 有新版本 ${r.latest}` : `${id} 已是最新 (${r.installed || r.latest})`);
  }, '检查更新失败', KEYS);

function updated(r: UpdateResult) {
  const title = r.changed ? `${r.id}: ${r.from || '?'} → ${r.to}` : `${r.id} 没有变化`;
  toast.success(title, { description: [r.restarted ? '已重启' : null, ...(r.notes ?? [])].filter(Boolean).join('\n') || undefined });
}

export const updateApp = (id: string, restart: boolean) =>
  run(async () => updated(await send<UpdateResult>('POST', `/api/apps/${enc(id)}/update`, { restart })), '更新失败', KEYS);

export const rollbackApp = (id: string, restart: boolean) =>
  run(async () => updated(await send<UpdateResult>('POST', `/api/apps/${enc(id)}/rollback`, { restart })), '回滚失败', KEYS);

export const trashPaths = (paths: string[]) =>
  run(async () => {
    const r = await send<{ trashed: { from: string }[] }>('POST', '/api/apps/trash', { paths });
    toast.success(`已移到回收站 ${r.trashed.length} 个文件`, { description: '在文件管理器的回收站里可以还原' });
  }, '移到回收站失败', KEYS);
