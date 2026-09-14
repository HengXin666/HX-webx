/**
 * 服务图标自动发现 —— 让面板卡片上能显示每个服务自己的图标。
 *
 * 为什么是"发现"而不是"让用户填": 绝大多数前端项目本来就有 favicon / PWA manifest,
 * 再让注册方手填一遍是重复劳动。所以顺序是
 *   注册项显式 icon → 页面 manifest 声明的图标 → <link rel="icon"> → /favicon.ico → og:image
 * 显式值永远优先（有些服务的 favicon 就是默认的 Vite 图标，用户想换就填）。
 *
 * 两个必须防的坑：
 *  1. **SPA 兜底会把 HTML 当图片返回**。dev server 对任何未知路径都回 index.html + 200，
 *     `/favicon.ico` 拿到的其实是一整页 HTML。只信 Content-Type 不够，必须验魔数(bytes)。
 *  2. **无限重定向 / 巨型文件**。只跟有限跳转、限制体积，超了就放弃（图标而已，不值得）。
 *  3. **`healthPath` 通常不是页面**。它一般是 `/healthz` 这种 JSON 健康端点，
 *     从那里抽 `<link rel="icon">` 什么都抽不到。所以页面候选要按
 *     `path 前缀 → healthPath → /` 依次试，哪个是 HTML 就用哪个。
 *
 * 决策与取舍见 .agents/notes/implemented/feature/2026-09-14-service-icons.md
 *
 * 结果在内存里缓存（成功 30 分钟、失败 10 秒）：图标基本不变，没必要每张卡片轮询时都抓一次。
 * 缓存只是加速，随时可从来源重建 —— 重启即回到"未缓存"状态，不会有过期事实。
 */
import type { RegisteredService } from './types.js';
import { serviceBaseUrls } from './processUtils.js';

/** 图标候选基址：localhost / 双栈要都试，见 processUtils.candidateHosts */
function originsOf(svc: RegisteredService): string[] {
  return serviceBaseUrls(svc.host, svc.port, svc.protocol);
}

/** 图标最大 512KB：再大就不是图标了 */
const MAX_BYTES = 512 * 1024;
/** 卡片上的理想图标尺寸：够 HiDPI 清晰，又不至于白下几百 KB */
const IDEAL_ICON_PX = 192;
const FETCH_TIMEOUT_MS = 3500;
const OK_TTL_MS = 30 * 60 * 1000;
/**
 * 失败只缓存 10 秒 —— 服务刚启动时第一次请求多半是失败的，
 * 缓存太久会让卡片在服务起来之后还挂着"没图标"的占位字母。
 * （前端也有对应的重试，见 web/src/components/ServiceIcon.tsx；两层都是为了自愈。）
 */
const FAIL_TTL_MS = 10 * 1000;

export interface ServiceIcon {
  /** 图标字节 */
  body: Buffer;
  /** 响应的 Content-Type（已按魔数校正过） */
  contentType: string;
  /** 内容哈希，用作 ETag */
  etag: string;
  /** 实际取到的地址（排障用） */
  srcUrl: string;
}

interface CacheEntry {
  icon: ServiceIcon | null;
  expiresAt: number;
}

/** 把可能是相对路径的地址补成绝对地址 */
function absolutize(url: string, base: string): string | null {
  try {
    return new URL(url, base).toString();
  } catch {
    return null;
  }
}

/**
 * 按魔数判断是不是图片，并给出校正后的 Content-Type。
 * 不可识别就返回 null —— SPA 的 HTML 兜底会被这一步拦掉。
 */
export function sniffImageType(buf: Buffer): string | null {
  if (buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return 'image/x-icon';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  // SVG 是文本：允许 BOM/空白/XML 声明在前
  const head = buf.toString('utf-8', 0, Math.min(buf.length, 512)).replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    return 'image/svg+xml';
  }
  return null;
}

/** 带超时与体积上限的抓取；非 2xx 或超限返回 null */
async function fetchLimited(url: string): Promise<{ body: Buffer; contentType: string } | null> {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'image/*,text/html,application/manifest+json;q=0.9,*/*;q=0.5' },
    });
    if (!res.ok) return null;
    const declared = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_BYTES) return null;
    return { body: buf, contentType: declared };
  } catch {
    return null;
  }
}

/** 从 <link>/<meta> 里挑图标候选（按优先级排序），返回绝对地址 */
export function extractIconCandidates(html: string, base: string): { icons: string[]; manifest: string | null } {
  const icons: string[] = [];
  const touch: string[] = [];
  let manifest: string | null = null;

  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = (/\brel\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? '').toLowerCase();
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (!href) continue;
    if (rel.includes('manifest')) {
      manifest ??= absolutize(href, base);
      continue;
    }
    if (rel.includes('apple-touch-icon')) {
      const abs = absolutize(href, base);
      if (abs) touch.push(abs);
      continue;
    }
    // 注意顺序：apple-touch-icon 也含 "icon"，必须放在上面先判掉
    if (rel === 'icon' || rel === 'shortcut icon' || rel.split(/\s+/).includes('icon')) {
      const abs = absolutize(href, base);
      if (abs) icons.push(abs);
    }
  }

  // og:image 兜底（有些站只声明了社交分享图）
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (!/property\s*=\s*["']og:image["']/i.test(tag)) continue;
    const content = /content\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    const abs = content ? absolutize(content, base) : null;
    if (abs) icons.push(abs);
    break;
  }

  return { icons: [...icons, ...touch], manifest };
}

/**
 * 从 PWA manifest 里挑一个合适的图标。
 *
 * **不是挑最大的**：manifest 常见 192 与 512 两档，卡片上只显示 30px 出头，
 * 选 512 会让每个卡片多下几百 KB（实测 HX-Email 的 512 是 375KB，192 只有 77KB）。
 * 所以按"离 192px 最近"排序 —— 既够清晰（HiDPI 也够），又不浪费带宽。
 * 尺寸无法解析的排最后（宁可要一个已知大小的）。
 */
export function pickManifestIcon(manifestJson: unknown, manifestUrl: string): string | null {
  const icons = (manifestJson as { icons?: Array<{ src?: string; sizes?: string }> })?.icons;
  if (!Array.isArray(icons) || icons.length === 0) return null;
  const scored = icons
    .filter((i) => typeof i?.src === 'string')
    .map((i) => {
      const m = /(\d+)x(\d+)/.exec(i.sizes ?? '');
      return { src: i.src as string, size: m ? Number(m[1]) : 0 };
    })
    .sort((a, b) => {
      if (a.size === 0) return 1;
      if (b.size === 0) return -1;
      return Math.abs(a.size - IDEAL_ICON_PX) - Math.abs(b.size - IDEAL_ICON_PX);
    });
  const best = scored[0];
  return best ? absolutize(best.src, manifestUrl) : null;
}

/** 发现一个服务可用的图标地址（不下载） */
async function discoverIconUrl(svc: RegisteredService): Promise<string | null> {
  const origins = originsOf(svc);

  // ① 显式指定优先
  const explicit = svc.icon?.trim();
  if (explicit) {
    const abs = /^https?:\/\//i.test(explicit) ? explicit : absolutize(explicit, `${origins[0]}/`);
    if (abs) return abs;
  }

  // ② 依次尝试可能承载 <link rel="icon"> 的页面（healthPath 往往只是 JSON 健康端点，见文件头第 3 条）
  //    外层再套一层候选基址：localhost 的 IPv4/IPv6 两种解析都要试过（见 processUtils.candidateHosts）
  for (const origin of origins) {
    for (const pageUrl of pageCandidates(svc, origin)) {
      const page = await fetchLimited(pageUrl);
      if (!page || !looksLikeHtml(page)) continue;

      const html = page.body.toString('utf-8');
      const { icons, manifest } = extractIconCandidates(html, pageUrl);

      if (manifest) {
        const mf = await fetchLimited(manifest);
        if (mf) {
          try {
            const picked = pickManifestIcon(JSON.parse(mf.body.toString('utf-8')), manifest);
            if (picked) return picked;
          } catch {
            /* manifest 不是合法 JSON，继续用 link 候选 */
          }
        }
      }
      if (icons.length > 0) return icons[0]!;
    }
  }

  // ③ 约定位置
  return `${origins[0]}/favicon.ico`;
}

/** 页面候选：根路径优先（面板入口），其次注册的 path 前缀与 healthPath */
function pageCandidates(svc: RegisteredService, origin: string): string[] {
  const raw = [
    svc.path && svc.path !== '/' ? `${origin}${svc.path}/` : null,
    `${origin}/`,
    svc.healthPath ? `${origin}${svc.healthPath.startsWith('/') ? svc.healthPath : `/${svc.healthPath}`}` : null,
  ];
  return [...new Set(raw.filter((u): u is string => u !== null))];
}

function looksLikeHtml(page: { body: Buffer; contentType: string }): boolean {
  return (
    page.contentType.includes('html') ||
    page.body.toString('utf-8', 0, 512).toLowerCase().includes('<html') ||
    page.body.toString('utf-8', 0, 512).toLowerCase().includes('<!doctype html')
  );
}

export class IconCache {
  private entries = new Map<string, CacheEntry>();
  private inflight = new Map<string, Promise<ServiceIcon | null>>();

  /** 缓存键：服务名 + 来源 + 显式图标（注册项改了就该重取） */
  private keyOf(svc: RegisteredService): string {
    return `${svc.name}|${svc.host}:${svc.port}|${svc.healthPath ?? ''}|${svc.icon ?? ''}`;
  }

  /** 取图标；没有就返回 null（调用方转 404，前端退回默认图标） */
  async get(svc: RegisteredService): Promise<ServiceIcon | null> {
    const key = this.keyOf(svc);
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.icon;

    const running = this.inflight.get(key);
    if (running) return running;

    const task = this.load(svc)
      .then((icon) => {
        this.entries.set(key, {
          icon,
          expiresAt: Date.now() + (icon ? OK_TTL_MS : FAIL_TTL_MS),
        });
        return icon;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  private async load(svc: RegisteredService): Promise<ServiceIcon | null> {
    try {
      const url = await discoverIconUrl(svc);
      if (!url) return null;
      const res = await fetchLimited(url);
      if (!res) return null;

      const type = sniffImageType(res.body);
      if (!type) return null; // 关键：SPA 的 HTML 兜底会走到这里被丢掉

      const { createHash } = await import('node:crypto');
      return {
        body: res.body,
        contentType: type,
        etag: createHash('sha256').update(res.body).digest('hex').slice(0, 32),
        srcUrl: url,
      };
    } catch {
      return null;
    }
  }

  /** 服务注销时顺手清掉，避免缓存无限增长 */
  forget(name: string): void {
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(`${name}|`)) this.entries.delete(key);
    }
  }
}
