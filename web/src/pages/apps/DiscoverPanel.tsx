// Programs found on this machine that are not in the launcher yet, imported in place without leaving the page
import { useMemo, useState } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@hx/ui/ui/avatar';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Checkbox } from '@hx/ui/ui/checkbox';
import { cn } from '@hx/ui/utils';
import { AppWindow, Download, Server, X } from 'lucide-react';
import type { DiscoveredApp } from '../../appTypes';
import { discoveredIconUrl, importApps } from '../../data/appActions';
import { quiet } from '../../data/actions';
import { useResource } from '../../data/store';
import { Loading, Section } from '../../ui/kit';

function Icon({ item }: { item: DiscoveredApp }) {
  const Fallback = item.kind === 'service' ? Server : AppWindow;
  return (
    <Avatar size="sm" className="rounded-md">
      {item.icon && <AvatarImage className="rounded-md object-contain" src={discoveredIconUrl(item.icon)} alt="" />}
      <AvatarFallback className="rounded-md bg-brand-soft text-brand">
        <Fallback className="size-1/2" />
      </AvatarFallback>
    </Avatar>
  );
}

export function DiscoverPanel({ onClose }: { onClose?: () => void }) {
  const found = useResource<DiscoveredApp[]>('appsDiscover', 30_000);
  const fresh = useMemo(() => (found.data ?? []).filter((d) => !d.registeredAs), [found.data]);
  // Everything starts selected except hidden helpers such as URL handlers
  const [sel, setSel] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const selected = sel ?? new Set(fresh.filter((d) => !d.hidden).map((d) => d.key));
  const picked = fresh.filter((d) => selected.has(d.key));
  const isOn = (d: DiscoveredApp) => selected.has(d.key);
  const toggle = (d: DiscoveredApp) => {
    const next = new Set(selected);
    if (!next.delete(d.key)) next.add(d.key);
    setSel(next);
  };

  const doImport = () => {
    setBusy(true);
    quiet(
      importApps(picked)
        .then(() => onClose?.())
        .finally(() => setBusy(false)),
    );
  };

  return (
    <Section
      className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-2 motion-safe:duration-200"
      title="本机发现的程序"
      description="来自开始菜单, ~/Apps 里的 AppImage 和已装的 hx-* 用户单元; 已有 systemd 单元的直接交给它, 不会多起一份"
      action={
        <>
          <Button size="sm" disabled={busy || picked.length === 0} onClick={doImport}>
            <Download /> 导入 {picked.length || ''}
          </Button>
          {onClose && (
            <Button variant="ghost" size="icon-sm" aria-label="收起" onClick={onClose}>
              <X />
            </Button>
          )}
        </>
      }
      flush
    >
      {found.loading ? (
        <div className="px-4">
          <Loading rows={2} />
        </div>
      ) : fresh.length === 0 ? (
        <p className="px-4 text-sm text-muted-foreground">没有新的程序, 本机的都已经在启动器里了</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-1 px-2">
          {fresh.map((d) => (
            <li key={d.key}>
              <label
                className={cn(
                  'flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent',
                  !isOn(d) && 'opacity-60',
                )}
              >
                <Checkbox checked={isOn(d)} onCheckedChange={() => toggle(d)} />
                <Icon item={d} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{d.title}</span>
                  <span className="block truncate font-mono text-[11px] text-muted-foreground" title={d.runner.type === 'unit' ? d.runner.unit : d.runner.exec.join(' ')}>
                    {d.runner.type === 'unit' ? d.runner.unit : d.runner.exec[0]?.split('/').pop()}
                  </span>
                </span>
                {d.runner.type === 'unit' && <Badge variant="outline">单元</Badge>}
                {d.hidden && <Badge variant="secondary">隐藏</Badge>}
              </label>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
