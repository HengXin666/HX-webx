// Webhook starting points, picked with ?preset= on /notifications/channels/new; every one is a plain webhook afterwards
import type { WebhookMethod } from '../../platformTypes';

export interface WebhookPreset {
  key: string;
  label: string;
  id: string;
  name: string;
  url: string;
  method: WebhookMethod;
  headers: Record<string, string>;
  bodyTemplate: string;
  hint: string;
}

export const PRESETS: WebhookPreset[] = [
  {
    key: 'ntfy',
    label: 'ntfy',
    id: 'ntfy',
    name: 'ntfy 推送',
    url: 'https://ntfy.sh/',
    method: 'POST',
    headers: {},
    bodyTemplate: '{"topic":"my-topic","title":"{{title}}","message":"{{body}}","tags":["{{level}}"]}',
    hint: '把 my-topic 换成你在 ntfy App 里订阅的主题; 自建服务把地址换成自己的',
  },
  {
    key: 'telegram',
    label: 'Telegram',
    id: 'telegram',
    name: 'Telegram 机器人',
    url: 'https://api.telegram.org/bot<TOKEN>/sendMessage',
    method: 'POST',
    headers: {},
    bodyTemplate: '{"chat_id":123456,"text":"{{title}}\\n{{body}}"}',
    hint: '<TOKEN> 换成 BotFather 给的令牌, chat_id 换成你的会话 id',
  },
  {
    key: 'gotify',
    label: 'Gotify',
    id: 'gotify',
    name: 'Gotify',
    url: 'https://gotify.example.com/message',
    method: 'POST',
    headers: { 'X-Gotify-Key': '<APP_TOKEN>' },
    bodyTemplate: '{"title":"{{title}}","message":"{{body}}","priority":5}',
    hint: '地址换成你的 Gotify, 请求头里填应用令牌',
  },
  {
    key: 'custom',
    label: '自定义 JSON',
    id: 'hook',
    name: 'Webhook',
    url: 'https://example.com/hook',
    method: 'POST',
    headers: {},
    bodyTemplate: '',
    hint: '模板留空时发送默认 JSON: title, body, level, kind, service, at',
  },
];

export const TEMPLATE_KEYS = ['title', 'body', 'level', 'kind', 'service', 'at', 'host'] as const;

// Mirrors the server check: the template with sample values substituted must parse as JSON
export function templateError(template: string): string | null {
  if (!template.trim()) return null;
  const rendered = template.replace(/\{\{(\w+)\}\}/g, (all, key: string) =>
    (TEMPLATE_KEYS as readonly string[]).includes(key) ? JSON.stringify(`sample "${key}"\n`).slice(1, -1) : all,
  );
  try {
    JSON.parse(rendered);
    return null;
  } catch (e) {
    return `代入占位符后不是合法 JSON: ${(e as Error).message}`;
  }
}
