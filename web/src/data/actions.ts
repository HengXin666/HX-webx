// Every mutation: call the API, toast the outcome, refetch what it touched. Failures toast and rethrow so a ConfirmDialog
// or StatefulButton can show them too; server messages are passed through unchanged
import { toast } from 'sonner';
import type {
  AutostartRunResult,
  CredentialType,
  GroupActionItem,
  GroupActionResult,
  GroupRequest,
  LaunchResult,
  OpsWatchdogItem,
  PortQueryResult,
  RegisterRequest,
  ReminderInput,
  ServiceGroupView,
  ServiceView,
  StopResult,
  UpdateServiceRequest,
} from '../types';
import { enc, get, send } from './api';
import { invalidate } from './store';

const CORE = ['services', 'groups', 'watchdog', 'autostart', 'info'];

async function run<T>(fn: () => Promise<T>, fail: string, keys: string[] = CORE): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    toast.error(fail, { description: (e as Error).message });
    throw e;
  } finally {
    invalidate(...keys);
  }
}

// Fire-and-forget for buttons that do not show their own failure state
export const quiet = (p: Promise<unknown>) => void p.catch(() => undefined);

export async function copyText(text: string, label?: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(label ? `已复制${label}` : '已复制', { description: text.length > 120 ? `${text.slice(0, 120)}…` : text });
  } catch {
    toast.error('复制失败', { description: '浏览器未授权剪贴板, 请手动复制' });
  }
}

export const registerService = (req: RegisterRequest) =>
  run(async () => {
    const s = await send<ServiceView>('POST', '/api/services', req);
    toast.success(`已注册 ${s.name}`, { description: `${s.protocol}://${s.host}:${s.port}` });
    return s;
  }, '注册失败');

export const updateService = (name: string, req: UpdateServiceRequest) =>
  run(async () => {
    const s = await send<ServiceView>('PUT', `/api/services/${enc(name)}`, req);
    toast.success(`已保存 ${s.name}`, { description: `${s.protocol}://${s.host}:${s.port}${s.healthPath ?? ''} · 进程未受影响` });
    return s;
  }, '保存失败');

export const unregisterService = (name: string) =>
  run(async () => {
    await send('DELETE', `/api/services/${enc(name)}`);
    toast.info(`已移除 ${name}`, { description: '进程仍在运行, 只是从列表消失' });
  }, '移除失败');

export const terminateService = (name: string) =>
  run(async () => {
    await send('POST', `/api/services/${enc(name)}/kill`, { signal: 'SIGTERM' });
    toast.success(`已向 ${name} 发送 SIGTERM`, { description: '按端口反查进程后优雅终止' });
  }, '终止失败');

// Kill only ends the process; the registration stays so the service can be started again
export const killService = (name: string) =>
  run(async () => {
    await send('POST', `/api/services/${enc(name)}/kill`, { signal: 'SIGKILL' });
    toast.success(`已强制杀死 ${name}`, { description: '进程已被 SIGKILL 终止; 注册项保留, 可直接再启动' });
  }, '杀死失败');

export const startService = (name: string) =>
  run(async () => {
    const r = await send<LaunchResult>('POST', `/api/services/${enc(name)}/start`, {});
    if (r.online && !r.warning) toast.success(`已启动 ${name}`, { description: `PID ${r.pid} · 端口就绪耗时 ${r.readyMs ?? '?'}ms` });
    else toast.warning(`${name} 已启动但未就绪`, { description: r.warning ?? '启动后端口未在宽限期内就绪' });
    return r;
  }, `启动 ${name} 失败`);

// Stop only touches the process group the panel started, never whatever listens on the port
export const stopService = (name: string) =>
  run(async () => {
    const r = await send<StopResult>('POST', `/api/services/${enc(name)}/stop`, { signal: 'SIGTERM' });
    (r.ok ? toast.success : toast.warning)(r.ok ? `已停止 ${name}` : `停止 ${name} 未完全成功`, { description: r.message });
    return r;
  }, '停止失败');

export const queryPort = (port: number) => get<PortQueryResult>(`/api/ports/${port}`);

// In edit mode the service itself is the listener on its port, so it is not a conflict
export async function checkPort(port: number, excludeName?: string): Promise<string | null> {
  const r = await queryPort(port);
  const others = r.services.filter((s) => s.name !== excludeName);
  if (others.length === 0 && r.processes.length === 0) return null;
  const parts: string[] = [];
  if (others.length > 0) parts.push(`已注册: ${others.map((s) => s.name).join(', ')}`);
  if (r.processes.length > 0) parts.push(`系统进程: ${r.processes.map((p) => `PID ${p.pid}`).join(', ')}`);
  return `端口 ${port} 已被占用 (${parts.join('; ')})`;
}

function groupToast(verb: '启动' | '停止', name: string, items: GroupActionItem[]): void {
  const failed = items.filter((i) => !i.ok);
  const description = items.map((i) => `${i.name}: ${i.message}`).join(' | ');
  if (failed.length === 0) toast.success(`${verb === '启动' ? '已启动' : '已关闭'} ${name}`, { description });
  else toast.warning(`${name} 有 ${failed.length} 个成员${verb === '启动' ? '没起来' : '未能停止'}`, { description });
}

export const startGroup = (name: string) =>
  run(async () => {
    const r = await send<GroupActionResult>('POST', `/api/groups/${enc(name)}/start`, {});
    groupToast('启动', name, r.items);
    return r;
  }, `启动 ${name} 失败`);

export const stopGroup = (name: string) =>
  run(async () => {
    const r = await send<GroupActionResult>('POST', `/api/groups/${enc(name)}/stop`, {});
    groupToast('停止', name, r.items);
    return r;
  }, `关闭 ${name} 失败`);

export const saveGroup = (req: GroupRequest) =>
  run(async () => {
    const g = await send<ServiceGroupView>('POST', '/api/groups', req);
    toast.success(`已保存服务组 ${g.name}`, { description: `${g.members.length} 个成员` });
    return g;
  }, '保存服务组失败');

export const deleteGroup = (name: string) =>
  run(async () => {
    await send('DELETE', `/api/groups/${enc(name)}`);
    toast.info(`已删除服务组 ${name}`, { description: '成员进程未受影响' });
  }, '删除失败');

// Re-saves the whole group: the group is one declaration and the server copy after refetch is the truth
export const setGroupAutostart = (g: ServiceGroupView, next: boolean) =>
  run(async () => {
    await send('POST', '/api/groups', {
      name: g.name,
      title: g.title,
      description: g.description,
      order: g.order,
      members: g.members,
      autostart: next,
      source: 'manual',
    } satisfies GroupRequest);
    if (next) toast.success(`已开启 ${g.name} 的开机自启`, { description: '面板下次被拉起时会按顺序把这组服务一并带起来' });
    else toast.info(`已关闭 ${g.name} 的开机自启`, { description: '不再自动拉起; 已经在跑的服务不受影响' });
  }, '保存自启开关失败');

export const runAutostart = () =>
  run(async () => {
    const r = await send<AutostartRunResult>('POST', '/api/autostart/run', {});
    const started = r.items.reduce((n, g) => n + g.items.filter((i) => i.action === 'started').length, 0);
    toast.success('自启编排已执行', { description: `本轮启动 ${started} 个服务${r.note ? ` · ${r.note}` : ''}` });
    return r;
  }, '自启编排失败');

export const setWatchdog = (name: string, enabled: boolean) =>
  run(async () => {
    await send<{ item: OpsWatchdogItem }>('POST', `/api/ops/watchdog/${enc(name)}`, { enabled });
    toast.success(`${name}: 看护已${enabled ? '开启' : '关闭'}`);
  }, '看护开关失败', [...CORE, 'events*']);

export const runWatchdog = () =>
  run(async () => {
    const r = await send<{ acted: number }>('POST', '/api/ops/watchdog/tick', {});
    toast.info(r.acted > 0 ? `本轮巡检处理了 ${r.acted} 个服务` : '本轮巡检没有需要处理的服务');
  }, '巡检失败', [...CORE, 'events*']);

export const testNotify = () =>
  run(async () => {
    const r = await send<{ ok: boolean; source?: string }>('POST', '/api/ops/notify/test', {});
    toast.success('测试通知已发送', { description: `通道来源进程 ${r.source ?? '未知'}` });
  }, '测试通知失败', ['events*']);

export const sampleResources = () =>
  run(async () => {
    await send('POST', '/api/ops/resources/tick', {});
    toast.success('已采集一轮');
  }, '采样失败', ['resources*']);

export const resetResources = () =>
  run(async () => {
    await send('POST', '/api/ops/resources/reset', {});
    toast.success('资源历史已清空');
  }, '清空失败', ['resources*']);

const R = ['reminders'];

export const saveReminder = (input: ReminderInput, id?: string) =>
  run(async () => {
    await send(id ? 'PUT' : 'POST', id ? `/api/reminders/${enc(id)}` : '/api/reminders', input);
    toast.success(id ? '提醒已更新' : '提醒已创建');
  }, '保存提醒失败', R);

export const setReminderEnabled = (id: string, enabled: boolean) =>
  run(() => send('PUT', `/api/reminders/${enc(id)}`, { enabled }), '切换失败', R);

export const deleteReminder = (id: string, name: string) =>
  run(async () => {
    await send('DELETE', `/api/reminders/${enc(id)}`);
    toast.success(`已删除提醒「${name}」`);
  }, '删除失败', R);

// The trigger request only returns after the user closes the notification, so it is not awaited
export function triggerReminder(id: string, name: string): void {
  toast.success(`已发出「${name}」`, { description: '去把它关掉吧' });
  void send('POST', `/api/reminders/${enc(id)}/trigger`).catch(() => undefined);
  setTimeout(() => invalidate('reminders'), 1500);
}

export const silenceReminder = (id: string, name: string) =>
  run(async () => {
    await send('POST', `/api/reminders/${enc(id)}/silence`);
    toast.info(`已停掉「${name}」的音效`);
  }, '静音失败', R);

const CRED = ['credentials', 'coverage'];

export const saveCredential = (service: string, body: { type: CredentialType } & Record<string, unknown>) =>
  run(async () => {
    await send('PUT', `/api/credentials/${enc(service)}`, body);
    toast.success(`已保存 ${service} 的代填凭据`, { description: '旧会话票已作废, 下次经代理访问即用新凭据' });
  }, '保存凭据失败', CRED);

export const deleteCredential = (service: string) =>
  run(async () => {
    await send('DELETE', `/api/credentials/${enc(service)}`);
    toast.info(`已删除 ${service} 的代填凭据`);
  }, '删除凭据失败', CRED);
