// Mutations of notification routing, the autostart plan and redeploy; same contract as actions.ts (toast, refetch, rethrow)
import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import type {
  AutostartPlan,
  AutostartPlanItem,
  ChannelInput,
  ChannelSendResult,
  MaskedChannel,
  NotifyCenterView,
  NotifyConfigView,
  QuietHours,
  RedeployResult,
  RouteRule,
} from '../platformTypes';
import { enc, send, sendKeepingData } from './api';
import { CORE, run } from './actions';
import { invalidate } from './store';

const NOTIFY = ['notifyConfig', 'notifications', 'notifyCenter', 'events*'];

// A stored webhook goes back as GET gave it: no url (keep the stored one) and *** header values (keep each stored value)
export function toChannelInput(c: MaskedChannel): ChannelInput {
  if (c.type === 'desktop') return c;
  const { urlMasked: _masked, ...rest } = c;
  return rest;
}

export interface NotifyPatch {
  channels?: ChannelInput[];
  rules?: RouteRule[];
  quietHours?: QuietHours;
}

export const saveNotifyConfig = (patch: NotifyPatch, done: string) =>
  run(
    async () => {
      const v = await send<NotifyConfigView>('PUT', '/api/notify/config', patch);
      toast.success(done);
      return v;
    },
    '保存通知设置失败',
    NOTIFY,
  );

export async function testChannel(id: string, name: string): Promise<ChannelSendResult> {
  try {
    const r = await sendKeepingData<ChannelSendResult>('POST', `/api/notify/channels/${enc(id)}/test`, {});
    if (!r.ok) throw new Error(r.data?.reason ?? r.error ?? '发送失败');
    toast.success(`已经由「${name}」发出测试通知`, { description: r.data?.status ? `对端返回 HTTP ${r.data.status}` : undefined });
    return r.data!;
  } catch (e) {
    toast.error(`「${name}」测试失败`, { description: (e as Error).message });
    throw e;
  } finally {
    invalidate('events*');
  }
}

export const markAllRead = () =>
  run(
    async () => {
      const v = await send<NotifyCenterView>('POST', '/api/notify/center/read', {});
      toast.success('已全部标为已读');
      return v;
    },
    '标记已读失败',
    NOTIFY,
  );

export const savePlan = (items: AutostartPlanItem[]) =>
  run(
    async () => {
      const p = await send<AutostartPlan>('PUT', '/api/autostart/plan', { items });
      toast.success('自启计划已保存', { description: `${p.items.length} 项, 下次开机按这个顺序拉起` });
      return p;
    },
    '保存自启计划失败',
    ['autostartPlan', ...CORE],
  );

export interface DeployRecord {
  result: RedeployResult;
  pull: boolean;
  at: number;
}

// Results of redeploys started from this tab, shown on the service page until it is left
const records = new Map<string, DeployRecord>();
const listeners = new Set<() => void>();

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useDeployRecord(name: string): DeployRecord | undefined {
  return useSyncExternalStore(subscribe, () => records.get(name));
}

export function clearDeployRecord(name: string): void {
  records.delete(name);
  for (const l of listeners) l();
}

// Its own request: the shared one throws away data on a 502, and a failed redeploy's steps are exactly what the user needs
export async function redeployService(name: string, pull: boolean): Promise<RedeployResult | undefined> {
  try {
    const r = await sendKeepingData<RedeployResult>('POST', `/api/services/${enc(name)}/redeploy`, { pull });
    if (r.data?.steps) {
      records.set(name, { result: r.data, pull, at: Date.now() });
      for (const l of listeners) l();
    }
    if (!r.ok) throw new Error(r.error);
    const total = r.data!.steps.reduce((n, s) => n + s.durationMs, 0);
    toast.success(`已重新部署 ${name}`, { description: `${r.data!.commit ? `提交 ${r.data!.commit} · ` : ''}用时 ${(total / 1000).toFixed(1)}s` });
    return r.data;
  } catch (e) {
    toast.error(`重新部署 ${name} 失败`, { description: (e as Error).message });
    throw e;
  } finally {
    invalidate(...CORE, 'events*', 'logs*');
  }
}
