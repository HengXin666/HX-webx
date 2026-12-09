// A service's own address, not the /proxy mapping. Loopback hosts become localhost so the browser falls back across v4 and v6
// (a dev server listening only on [::1] is unreachable at 127.0.0.1); see .agents/notes/implemented/bug-fix/2026-10-05-open-must-target-direct-url.md
import type { RegisteredService } from './types';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export type UrlParts = Pick<RegisteredService, 'protocol' | 'host' | 'port' | 'path'>;

export function serviceDirectUrl(svc: UrlParts): string {
  const host = LOOPBACK_HOSTS.has(svc.host) ? 'localhost' : svc.host;
  const basePath = svc.path && svc.path !== '/' ? svc.path : '';
  return svc.protocol + '://' + host + ':' + svc.port + basePath + '/';
}

export const proxyUrl = (name: string) => `${window.location.origin}/proxy/${encodeURIComponent(name)}/`;
