// Every mutation: call the API, toast the outcome, refetch what it touched. Failures toast and rethrow so a ConfirmDialog
// or StatefulButton can show them too; server messages are passed through unchanged
import { toast } from 'sonner';
import type {
  CredentialType,
  LaunchResult,
  RegisterRequest,
  ServiceView,
  StopResult,
  UpdateServiceRequest,
} from '../types';
import { enc, send } from './api';
import { invalidate } from './store';

// One snapshot feeds every core key; the page extras that mirror the same state are refetched with it
export const CORE = ['services', 'ports'];

export async function run<T>(fn: () => Promise<T>, fail: string, keys: string[] = CORE): Promise<T> {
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

export const updateService = (name: string, req: UpdateServiceRequest) =>
  run(async () => {
    const s = await send<ServiceView>('PUT', `/api/services/${enc(name)}`, req);
    toast.success(`已保存 ${s.name}`, { description: `${s.protocol}://${s.host}:${s.port}${s.healthPath ?? ''} · 进程未受影响` });
    return s;
  }, '保存失败');

// Remove stops the process the panel started, then forgets the registration
export const removeService = (name: string) =>
  run(async () => {
    const r = await send<{ stopped: boolean; orphanRunning?: boolean }>('DELETE', `/api/services/${enc(name)}`);
    toast.info(`已移除 ${name}`, { description: r.orphanRunning ? '它不是面板启动的, 进程仍在运行' : r.stopped ? '进程已停止, 注册项已删除' : '注册项已删除' });
  }, '移除失败');

export const startService = (name: string) =>
  run(async () => {
    const r = await send<LaunchResult>('POST', `/api/services/${enc(name)}/start`, {});
    if (r.online && !r.warning) toast.success(`已启动 ${name}`, { description: `PID ${r.pid} · 端口就绪耗时 ${r.readyMs ?? '?'}ms` });
    else toast.warning(`${name} 已启动但未就绪`, { description: r.warning ?? '启动后端口未在宽限期内就绪' });
    return r;
  }, `启动 ${name} 失败`);

// SIGTERM, then SIGKILL after the grace period; a service the panel did not start is stopped by its port
export const stopService = (name: string) =>
  run(async () => {
    const r = await send<StopResult>('POST', `/api/services/${enc(name)}/stop`, {});
    (r.ok ? toast.success : toast.warning)(r.ok ? `已停止 ${name}` : `停止 ${name} 未完全成功`, { description: r.message });
    return r;
  }, '停止失败');

// A blank port is chosen by the panel from its high range, so a new service never lands on a framework default
export const createService = (req: Omit<RegisterRequest, 'port'> & { port?: number }) =>
  run(async () => {
    const port = req.port ?? (await send<{ port: number }>('POST', '/api/ports/allocate', { name: req.name })).port;
    const s = await send<ServiceView>('POST', '/api/services', { ...req, port });
    toast.success(`已添加 ${s.name}`, { description: `端口 ${s.port}` });
    if (s.startCommand?.trim()) await startService(s.name).catch(() => undefined);
    return s;
  }, '添加失败');

// Something already listens on the port: keep it as a bookmark and proxy target, the panel does not start it
export const registerExternal = (name: string, port: number) =>
  run(async () => {
    const s = await send<ServiceView>('POST', '/api/services', { name, port });
    toast.success(`已登记 ${s.name}`, { description: `外部服务 · 端口 ${s.port}` });
    return s;
  }, '登记失败');

export const setPinned = (name: string, pinned: boolean) =>
  run(async () => {
    await send('POST', `/api/services/${enc(name)}/pin`, { pinned });
    toast.success(pinned ? `${name} 已设为常驻` : `${name} 不再常驻`, { description: pinned ? '面板开机时会拉起它, 崩溃后一直退避重试' : '开机不再自动拉起; 崩溃重启照常' });
  }, '常驻开关失败');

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
