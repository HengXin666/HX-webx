// Service icon with a health dot. A 404 is remembered per name and registration version, so the image is requested once
// per page life instead of retried; editing the registration (new updatedAt) asks again
import { useState } from 'react';
import { Avatar, AvatarBadge, AvatarFallback, AvatarImage } from '@hx/ui/ui/avatar';
import { cn } from '@hx/ui/utils';
import type { ServiceView } from '../types';

const missing = new Set<string>();

export function ServiceIcon({ svc, size = 'default', dot = true }: { svc: Pick<ServiceView, 'name' | 'updatedAt' | 'online' | 'failCount'>; size?: 'sm' | 'default' | 'lg'; dot?: boolean }) {
  const key = `${svc.name}@${svc.updatedAt}`;
  const [, rerender] = useState(0);
  const label = svc.online ? '在线' : svc.failCount > 0 ? '最近检查失败' : '离线';
  return (
    <Avatar size={size} className="overflow-visible rounded-md">
      {!missing.has(key) && (
        <AvatarImage
          className="rounded-md bg-card object-contain"
          src={`/api/services/${encodeURIComponent(svc.name)}/icon?v=${svc.updatedAt}`}
          alt=""
          onLoadingStatusChange={(s) => {
            if (s === 'error') {
              missing.add(key);
              rerender((n) => n + 1);
            }
          }}
        />
      )}
      <AvatarFallback className="rounded-md bg-brand-soft font-semibold text-brand">{svc.name.slice(0, 1).toUpperCase()}</AvatarFallback>
      {dot && (
        <AvatarBadge
          aria-label={label}
          className={cn(svc.online ? 'bg-success' : svc.failCount > 0 ? 'bg-warning' : 'bg-muted-foreground/50')}
        />
      )}
    </Avatar>
  );
}
