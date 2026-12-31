// Launcher mutations: success shows as the tile's own state change, only failures toast
import type { AppView, DiscoveredApp } from '../appTypes';
import { enc, send } from './api';
import { run } from './actions';

const KEYS = ['apps', 'appsDiscover'];

export type AppAction = 'start' | 'stop' | 'restart';

export const appAction = (id: string, action: AppAction) =>
  run(() => send<AppView>('POST', `/api/apps/${enc(id)}/${action}`), { start: '启动失败', stop: '停止失败', restart: '重启失败' }[action], KEYS);

export const setPinned = (id: string, pinned: boolean) => run(() => send('PUT', `/api/apps/${enc(id)}`, { pinned }), '置顶失败', KEYS);

export const removeApp = (id: string) => run(() => send('DELETE', `/api/apps/${enc(id)}`), '移除失败', KEYS);

export const importApps = (items: DiscoveredApp[]) =>
  run(() => send<{ imported: AppView[]; skipped: string[] }>('POST', '/api/apps/import', { keys: items.map((i) => i.key) }), '导入失败', KEYS);

export const appIconUrl = (id: string) => `/api/apps/${enc(id)}/icon`;
export const discoveredIconUrl = (path: string) => `/api/apps-icon?path=${enc(path)}`;
