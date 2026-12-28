// Ctrl/Cmd+K jump list: pages, services, projects and the create action. It is a navigation tool, so its open state stays out of the URL
import { useEffect, useState } from 'react';
import { Button } from '@hx/ui/ui/button';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@hx/ui/ui/command';
import { Kbd } from '@hx/ui/ui/kbd';
import { FolderGit2, Plus, Search } from 'lucide-react';
import { useCore } from '../data/hooks';
import { href, serviceHref } from '../route';
import { navigate } from '../router';
import { ServiceIcon } from '../ui/ServiceIcon';
import { NAV } from './nav';

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const { services, projects } = useCore();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };

  return (
    <>
      <Button variant="outline" size="sm" className="w-44 justify-start gap-2 text-muted-foreground max-md:w-auto" onClick={() => setOpen(true)}>
        <Search />
        <span className="max-md:hidden">搜索服务或页面</span>
        <Kbd className="ml-auto max-md:hidden">Ctrl K</Kbd>
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen} title="跳转" description="搜索服务, 项目或页面">
        <CommandInput placeholder="服务名 / 端口 / 页面…" />
        <CommandList>
          <CommandEmpty>没有匹配项</CommandEmpty>
          <CommandGroup heading="动作">
            <CommandItem onSelect={() => go(href({ page: 'service-new' }))}>
              <Plus /> 新建服务
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading="页面">
            {NAV.map((i) => (
              <CommandItem key={i.to} value={`page ${i.label} ${i.to}`} onSelect={() => go(i.to)}>
                <i.icon /> {i.label}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading="服务">
            {services.map((s) => (
              <CommandItem key={s.name} value={`svc ${s.name} ${s.port} ${s.description ?? ''}`} onSelect={() => go(serviceHref(s.name))}>
                <ServiceIcon svc={s} size="sm" />
                <span className="font-mono">{s.name}</span>
                <span className="ml-auto font-mono text-xs text-muted-foreground">:{s.port}</span>
              </CommandItem>
            ))}
          </CommandGroup>
          {projects.length > 0 && (
            <CommandGroup heading="项目">
              {projects.map((p) => (
                <CommandItem key={p.name} value={`proj ${p.name}`} onSelect={() => go(href({ page: 'services' }, { project: p.name }))}>
                  <FolderGit2 /> {p.name}
                  <span className="ml-auto text-xs text-muted-foreground">
                    {p.onlineCount}/{p.total}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </CommandDialog>
    </>
  );
}
