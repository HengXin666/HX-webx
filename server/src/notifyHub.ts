// Notification routing over channels, quiet hours, rate-limit digest and the in-panel read cursor; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EventStore, OpsEvent } from './events.js';
import type { Notifier } from './notify.js';
import { NOTIFY_DEDUPE_MS, NOTIFY_MAX_PER_MINUTE } from './notify.js';
import {
  applyConfigUpdate,
  inQuietHours,
  maskChannel,
  parseStoredConfig,
  renderBody,
  renderUrl,
  routeAlert,
  templateValues,
} from './notifyConfig.js';
import type {
  ChannelSendResult,
  NotifyAlert,
  NotifyCenterView,
  NotifyChannel,
  NotifyConfig,
  NotifyConfigView,
  WebhookChannel,
} from './platformTypes.js';

const WEBHOOK_TIMEOUT_MS = 5000;
const CENTER_MAX = 200;
const CENTER_LOAD_DAYS = 7;

/** Events that belong in the in-panel center: warnings and errors, minus delivery bookkeeping and per-step deploy lines */
export function isNotifiable(e: OpsEvent): boolean {
  return (e.level === 'warn' || e.level === 'error') && !e.type.startsWith('notify.') && e.type !== 'deploy.step' && e.type !== 'release.step';
}

export interface NotifyHubDeps {
  dataDir: string;
  notifier: Pick<Notifier, 'send' | 'availability'>;
  events: EventStore;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Gate {
  lastSent: Map<string, number>;
  recent: number[];
}

export class NotifyHub {
  private config: NotifyConfig;
  private readonly file: string;
  /** Channel id to alerts dropped by its rate limit since its last delivery */
  private dropped = new Map<string, number>();
  private gates = new Map<string, Gate>();
  /** Notifiable events, oldest first */
  private center: OpsEvent[] = [];
  private readonly now: () => number;

  constructor(private deps: NotifyHubDeps) {
    this.now = deps.now ?? Date.now;
    this.file = join(deps.dataDir, 'notify.json');
    const fresh = !existsSync(this.file);
    let raw: unknown = null;
    try {
      if (!fresh) raw = JSON.parse(readFileSync(this.file, 'utf-8'));
    } catch (err) {
      console.warn('[notify] notify.json 读取失败, 使用默认配置:', (err as Error).message);
    }
    this.config = parseStoredConfig(raw, this.now());
    if (fresh) this.persist();
    this.loadCenter();
    deps.events.subscribe((e) => {
      if (!isNotifiable(e)) return;
      this.center.push(e);
      if (this.center.length > CENTER_MAX) this.center.splice(0, this.center.length - CENTER_MAX);
    });
  }

  private loadCenter(): void {
    const today = this.now();
    const found: OpsEvent[] = [];
    for (let d = CENTER_LOAD_DAYS - 1; d >= 0; d--) {
      found.push(...this.deps.events.readDay(today - d * 86_400_000, 5000).filter(isNotifiable));
    }
    this.center = found.slice(-CENTER_MAX);
  }

  private persist(): void {
    try {
      mkdirSync(this.deps.dataDir, { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.config, null, 2), { encoding: 'utf-8', mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      console.error('[notify] notify.json 落盘失败:', (err as Error).message);
    }
  }

  view(): NotifyConfigView {
    return {
      channels: this.config.channels.map(maskChannel),
      rules: this.config.rules,
      quietHours: this.config.quietHours,
      quietNow: this.quietNow(),
      desktop: this.deps.notifier.availability(),
    };
  }

  /** Throws NotifyConfigError on invalid input; nothing is stored then */
  update(body: unknown): NotifyConfigView {
    this.config = applyConfigUpdate(this.config, body);
    this.persist();
    return this.view();
  }

  quietNow(): boolean {
    return inQuietHours(this.config.quietHours, this.now());
  }

  /** Route one alert; every outcome, including suppression, lands in the event log */
  async dispatch(alert: NotifyAlert): Promise<ChannelSendResult[]> {
    const at = this.now();
    const routes = routeAlert(this.config, alert);
    const skip = (why: string, detail: Record<string, string>): ChannelSendResult[] => {
      this.deps.events.append({ level: 'info', type: 'notify.skipped', service: alert.service, message: `${alert.title} — 未发送: ${why}`, detail: { kind: alert.kind, ...detail } });
      return [];
    };
    if (routes.length === 0) return skip('没有匹配的通知路由', {});
    const q = this.config.quietHours;
    if (inQuietHours(q, at) && !(q.allowErrors && alert.level === 'error')) {
      return skip(`免打扰时段 ${q.start}-${q.end}`, { channels: routes.join(',') });
    }
    const results: ChannelSendResult[] = [];
    for (const id of routes) {
      const channel = this.config.channels.find((c) => c.id === id)!;
      results.push(await this.deliver(channel, alert, at, false));
    }
    return results;
  }

  /** Send a fixed test message through one channel, ignoring rules, quiet hours and limits */
  async test(id: string): Promise<ChannelSendResult | null> {
    const channel = this.config.channels.find((c) => c.id === id);
    if (!channel) return null;
    const alert: NotifyAlert = {
      kind: 'notify.test',
      level: 'info',
      title: 'HX-WebX 通知渠道测试',
      body: `渠道「${channel.name}」可用。收到这条说明服务出事时你能被通知到。`,
      tag: `hx-webx:test:${id}:${this.now()}`,
    };
    return this.deliver(channel, alert, this.now(), true);
  }

  private async deliver(channel: NotifyChannel, alert: NotifyAlert, at: number, test: boolean): Promise<ChannelSendResult> {
    const before = this.dropped.get(channel.id) ?? 0;
    const body = before > 0 ? `${alert.body}\n(另有 ${before} 条通知因限流未送达, 见面板通知中心)` : alert.body;
    const sent = { ...alert, body };
    const urgency = alert.level === 'error' ? 'critical' : alert.level === 'warn' ? 'normal' : 'low';
    let r: ChannelSendResult;
    if (channel.type === 'desktop') {
      const out = await this.deps.notifier.send({ title: sent.title, body: sent.body, urgency, tag: sent.tag });
      r = { channel: channel.id, ok: out.ok, reason: out.reason, ...(out.deduped ? { deduped: true } : {}), ...(out.rateLimited ? { rateLimited: true } : {}) };
    } else {
      r = test ? await this.postWebhook(channel, sent, at) : await this.gatedWebhook(channel, sent, at);
    }
    if (r.ok) this.dropped.delete(channel.id);
    else if (r.rateLimited) this.dropped.set(channel.id, before + 1);

    const where = channel.type === 'desktop' ? '桌面通知' : `webhook「${channel.name}」`;
    const detail = { urgency, channel: channel.id, kind: alert.kind, ...(test ? { test: true } : {}), ...(before > 0 && r.ok ? { digested: before } : {}) };
    if (r.ok) {
      this.deps.events.append({ level: 'info', type: 'notify.sent', service: alert.service, message: `已发送${where}: ${alert.title}`, detail });
    } else {
      this.deps.events.append({
        level: r.deduped ? 'info' : 'warn',
        type: r.deduped ? 'notify.skipped' : 'notify.failed',
        service: alert.service,
        message: `${alert.title} — ${where}未送达: ${r.reason ?? '未知原因'}`,
        detail,
      });
    }
    return r;
  }

  private async gatedWebhook(channel: WebhookChannel, alert: NotifyAlert, at: number): Promise<ChannelSendResult> {
    let gate = this.gates.get(channel.id);
    if (!gate) this.gates.set(channel.id, (gate = { lastSent: new Map(), recent: [] }));
    const last = gate.lastSent.get(alert.tag);
    if (last !== undefined && at - last < NOTIFY_DEDUPE_MS) {
      return { channel: channel.id, ok: false, deduped: true, reason: `${NOTIFY_DEDUPE_MS / 1000}s 内已发过同类通知` };
    }
    gate.recent = gate.recent.filter((t) => at - t < 60_000);
    if (gate.recent.length >= NOTIFY_MAX_PER_MINUTE) {
      return { channel: channel.id, ok: false, rateLimited: true, reason: `已达到每分钟 ${NOTIFY_MAX_PER_MINUTE} 条上限` };
    }
    const r = await this.postWebhook(channel, alert, at);
    if (r.ok) {
      gate.lastSent.set(alert.tag, at);
      gate.recent.push(at);
    }
    return r;
  }

  private async postWebhook(channel: WebhookChannel, alert: NotifyAlert, at: number): Promise<ChannelSendResult> {
    const values = templateValues(alert, at);
    const doFetch = this.deps.fetch ?? fetch;
    try {
      const res = await doFetch(renderUrl(channel.url, values), {
        method: channel.method,
        headers: { 'content-type': 'application/json', ...channel.headers },
        body: channel.method === 'GET' ? undefined : renderBody(channel.bodyTemplate, values),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      return res.ok
        ? { channel: channel.id, ok: true, status: res.status }
        : { channel: channel.id, ok: false, status: res.status, reason: `HTTP ${res.status}` };
    } catch (err) {
      return { channel: channel.id, ok: false, reason: `请求失败: ${(err as Error).message}` };
    }
  }

  unread(): number {
    const cursor = this.config.center.lastReadAt;
    return this.center.filter((e) => e.at > cursor).length;
  }

  get lastReadAt(): number {
    return this.config.center.lastReadAt;
  }

  centerView(limit = 50): NotifyCenterView {
    const n = Math.min(Math.max(Math.floor(limit) || 50, 1), CENTER_MAX);
    return { lastReadAt: this.lastReadAt, unread: this.unread(), items: this.center.slice(-n).reverse() };
  }

  /** Move the read cursor forward to until (default now); it never moves back */
  markRead(until?: number): NotifyCenterView {
    const target = Math.min(until ?? this.now(), this.now());
    if (target > this.config.center.lastReadAt) {
      this.config = { ...this.config, center: { lastReadAt: target } };
      this.persist();
    }
    return this.centerView();
  }
}
