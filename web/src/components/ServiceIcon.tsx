import { useEffect, useRef, useState } from 'react';
import { cn, StateDot } from '@hx/ui';
import type { ServiceView } from '../types';

/** 失败后的重试节奏（ms）：服务刚起来时图标端点可能还没就绪，别让占位字母一直挂着 */
const RETRY_DELAYS_MS = [2000, 4000, 8000, 16000, 32000];

/**
 * 服务图标 —— 卡片与端口面板共用的"这个服务长什么样"。
 *
 * 决策见 .agents/notes/implemented/feature/2026-09-14-service-icons.md
 *
 * 图标由服务端自动发现（`/api/services/<name>/icon`，见 server/src/favicon.ts），
 * 找不到就退回「注册名首字母 + 渐变底」—— 宁可给一个稳定的占位，
 * 也不要在卡片上留一个破图。
 *
 * `?v=<updatedAt>` 是缓存键：注册项一改（比如手动指定了 icon），
 * 地址就变了，浏览器不会拿旧图标。
 */
export function ServiceIcon({
  svc,
  size = 34,
}: {
  svc: ServiceView;
  size?: number;
}) {
  /** 0 = 正在用真实图标；>0 = 已失败次数，>RETRY_DELAYS_MS.length 后放弃，显示占位 */
  const [attempt, setAttempt] = useState(0);
  /** 用作 src 上的缓存键：每次重试都换一个，绕开浏览器对该 URL 的失败记忆 */
  const [nonce, setNonce] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const gaveUp = attempt > RETRY_DELAYS_MS.length;

  // 服务名 / 注册信息变化：重来一轮
  useEffect(() => {
    setAttempt(0);
    setNonce((n) => n + 1);
  }, [svc.name, svc.updatedAt, svc.icon]);

  // 服务从离线变在线：多半是刚起来，再试一次图标
  useEffect(() => {
    if (svc.online) {
      setAttempt(0);
      setNonce((n) => n + 1);
    }
  }, [svc.online]);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const style = { width: size, height: size, borderRadius: Math.round(size * 0.28) };

  if (gaveUp) {
    return (
      <span
        className="grid shrink-0 select-none place-items-center border border-transparent bg-gradient-to-br from-primary to-link text-[15px] font-bold text-white"
        style={style}
        title={`${svc.name}（未发现图标）`}
      >
        {svc.name.slice(0, 1).toUpperCase()}
      </span>
    );
  }

  return (
    <img
      className="block shrink-0 border border-border bg-card object-contain"
      style={style}
      src={`/api/services/${encodeURIComponent(svc.name)}/icon?v=${svc.updatedAt}&r=${nonce}`}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => {
        const next = attempt + 1;
        setAttempt(next);
        const delay = RETRY_DELAYS_MS[next - 1];
        if (delay !== undefined) {
          timer.current = setTimeout(() => setNonce((n) => n + 1), delay);
        }
      }}
    />
  );
}

/**
 * 图标 + 右下角在线状态点（卡片头部的组合件）.
 *
 * 状态点用库的 StateDot: 它把读屏文本一起给齐了 (圆点对读屏用户等于零信息),
 * 而手写一个彩色 span 在无障碍树里什么都不表示. 三档映射:
 *   在线 -> ok / 最近检查失败 -> warn / 离线 -> idle
 */
export function ServiceIconWithStatus({ svc, size = 38 }: { svc: ServiceView; size?: number }) {
  const tone = svc.online ? 'ok' : svc.failCount > 0 ? 'warn' : 'idle';
  const label = svc.online ? '在线' : svc.failCount > 0 ? '最近检查失败' : '离线/未知';
  return (
    <span
      className="relative inline-block shrink-0"
      style={{ width: size, height: size }}
      title={label}
    >
      <ServiceIcon svc={svc} size={size} />
      <StateDot
        tone={tone}
        label={label}
        className={cn(
          'absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-background',
          svc.online && 'animate-pulse',
        )}
      />
    </span>
  );
}
