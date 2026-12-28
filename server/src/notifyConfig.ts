// Pure parts of notification delivery: config parsing, masking, templates; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import type {
  MaskedChannel,
  NotifyAlert,
  NotifyChannel,
  NotifyConfig,
  WebhookChannel,
  WebhookMethod,
} from './platformTypes.js';

export const MASK = '***';
const CHANNEL_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const METHODS: WebhookMethod[] = ['POST', 'PUT', 'GET'];
const MAX_CHANNELS = 16;
const TEMPLATE_KEYS = ['title', 'body', 'level', 'kind', 'service', 'at', 'host'] as const;

export class NotifyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotifyConfigError';
  }
}

/** Every alert goes to every enabled channel; the desktop is on by default */
export function defaultNotifyConfig(now: number): NotifyConfig {
  return {
    version: 1,
    channels: [{ id: 'desktop', type: 'desktop', name: '桌面通知', enabled: true }],
    center: { lastReadAt: now },
  };
}

const str = (v: unknown, field: string, max = 200): string => {
  if (typeof v !== 'string') throw new NotifyConfigError(`${field} 必须是字符串`);
  if (v.length > max) throw new NotifyConfigError(`${field} 超过 ${max} 字符`);
  return v;
};

/** Values the template engine sees; strings are JSON-escaped in bodies and URL-encoded in urls */
export function templateValues(alert: NotifyAlert, at: number): Record<string, string> {
  return {
    title: alert.title,
    body: alert.body,
    level: alert.level,
    kind: alert.kind,
    service: alert.service ?? '',
    at: new Date(at).toISOString(),
    host: process.env.HX_WEBX_HOST_LABEL ?? 'hx-webx',
  };
}

export function renderBody(template: string | undefined, values: Record<string, string>): string {
  if (!template?.trim()) {
    return JSON.stringify({ title: values.title, body: values.body, level: values.level, kind: values.kind, service: values.service, at: values.at });
  }
  return template.replace(/\{\{(\w+)\}\}/g, (all, key: string) =>
    key in values ? JSON.stringify(values[key]).slice(1, -1) : all,
  );
}

export function renderUrl(url: string, values: Record<string, string>): string {
  return url.replace(/\{\{(\w+)\}\}/g, (all, key: string) => (key in values ? encodeURIComponent(values[key]!) : all));
}

function sampleValues(): Record<string, string> {
  return Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, `sample "${k}"\n`]));
}

function parseWebhook(raw: Record<string, unknown>, prev: WebhookChannel | undefined): WebhookChannel {
  const id = str(raw.id, 'channel.id', 32);
  const urlIn = raw.url === undefined || raw.url === '' ? prev?.url : str(raw.url, `${id}.url`, 2000);
  if (!urlIn) throw new NotifyConfigError(`${id}.url 不能为空`);
  let parsed: URL;
  try {
    parsed = new URL(renderUrl(urlIn, sampleValues()));
  } catch {
    throw new NotifyConfigError(`${id}.url 不是合法 URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new NotifyConfigError(`${id}.url 只支持 http/https`);
  const method = (raw.method ?? 'POST') as WebhookMethod;
  if (!METHODS.includes(method)) throw new NotifyConfigError(`${id}.method 必须是 ${METHODS.join(' / ')}`);
  const headersIn = raw.headers ?? {};
  if (typeof headersIn !== 'object' || headersIn === null || Array.isArray(headersIn)) {
    throw new NotifyConfigError(`${id}.headers 必须是对象`);
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(headersIn as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(k)) throw new NotifyConfigError(`${id}.headers 名不合法: ${k}`);
    const value = str(v, `${id}.headers.${k}`, 2000);
    const kept = value === MASK ? prev?.headers[k] : value;
    if (kept === undefined) throw new NotifyConfigError(`${id}.headers.${k} 是掩码但没有已保存的值`);
    headers[k] = kept;
  }
  const bodyTemplate = raw.bodyTemplate === undefined || raw.bodyTemplate === null ? undefined : str(raw.bodyTemplate, `${id}.bodyTemplate`, 4000);
  if (bodyTemplate?.trim()) {
    try {
      JSON.parse(renderBody(bodyTemplate, sampleValues()));
    } catch {
      throw new NotifyConfigError(`${id}.bodyTemplate 代入占位符后不是合法 JSON`);
    }
  }
  return {
    id,
    type: 'webhook',
    name: raw.name === undefined ? id : str(raw.name, `${id}.name`, 64),
    enabled: raw.enabled !== false,
    url: urlIn,
    method,
    headers,
    ...(bodyTemplate?.trim() ? { bodyTemplate } : {}),
  };
}

function parseChannels(raw: unknown, prev: NotifyChannel[]): NotifyChannel[] {
  if (!Array.isArray(raw)) throw new NotifyConfigError('channels 必须是数组');
  if (raw.length > MAX_CHANNELS) throw new NotifyConfigError(`channels 最多 ${MAX_CHANNELS} 个`);
  const out: NotifyChannel[] = [];
  const seen = new Set<string>();
  for (const item of raw as Array<Record<string, unknown>>) {
    if (typeof item !== 'object' || item === null) throw new NotifyConfigError('channel 必须是对象');
    const id = str(item.id, 'channel.id', 32);
    if (!CHANNEL_ID.test(id)) throw new NotifyConfigError(`channel.id 不合法: ${id}`);
    if (seen.has(id)) throw new NotifyConfigError(`channel.id 重复: ${id}`);
    seen.add(id);
    if (id === 'desktop' || item.type === 'desktop') {
      if (id !== 'desktop' || item.type !== 'desktop') throw new NotifyConfigError('desktop 渠道的 id 与 type 都必须是 desktop');
      out.push({ id: 'desktop', type: 'desktop', name: item.name === undefined ? '桌面通知' : str(item.name, 'desktop.name', 64), enabled: item.enabled !== false });
      continue;
    }
    if (item.type !== 'webhook') throw new NotifyConfigError(`channel ${id} 的 type 必须是 desktop 或 webhook`);
    const before = prev.find((c): c is WebhookChannel => c.id === id && c.type === 'webhook');
    out.push(parseWebhook(item, before));
  }
  if (!seen.has('desktop')) out.unshift({ id: 'desktop', type: 'desktop', name: '桌面通知', enabled: false });
  return out;
}

/** PUT body over the stored config; omitted sections stay as they are */
export function applyConfigUpdate(prev: NotifyConfig, body: unknown): NotifyConfig {
  if (typeof body !== 'object' || body === null) throw new NotifyConfigError('请求体必须是对象');
  const b = body as Record<string, unknown>;
  const channels = b.channels === undefined ? prev.channels : parseChannels(b.channels, prev.channels);
  return { version: 1, channels, center: prev.center };
}

/** Load-time parse; anything unreadable falls back to defaults with the read cursor kept */
export function parseStoredConfig(raw: unknown, now: number): NotifyConfig {
  const base = defaultNotifyConfig(now);
  if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown }).version !== 1) return base;
  const lastReadAt = Number((raw as NotifyConfig).center?.lastReadAt);
  const center = { lastReadAt: Number.isFinite(lastReadAt) ? lastReadAt : now };
  try {
    return { ...applyConfigUpdate(base, raw), center };
  } catch {
    return { ...base, center };
  }
}

export function maskUrl(url: string): string {
  try {
    const u = new URL(url.replace(/\{\{\w+\}\}/g, 'x'));
    return u.pathname === '/' && !u.search ? `${u.protocol}//${u.host}/` : `${u.protocol}//${u.host}/${MASK}`;
  } catch {
    return MASK;
  }
}

export function maskChannel(c: NotifyChannel): MaskedChannel {
  if (c.type === 'desktop') return c;
  const { url, ...rest } = c;
  return { ...rest, urlMasked: maskUrl(url), headers: Object.fromEntries(Object.keys(c.headers).map((k) => [k, MASK])) };
}

/** Enabled channel ids, in config order: there are no routing rules, every alert goes everywhere enabled */
export function routeAlert(config: NotifyConfig): string[] {
  return config.channels.filter((c) => c.enabled).map((c) => c.id);
}
