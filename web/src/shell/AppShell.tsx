// Sidebar + top bar frame around every signed-in page
import { useMemo, type ReactNode } from 'react';
import { Badge } from '@hx/ui/ui/badge';
import { Separator } from '@hx/ui/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from '@hx/ui/ui/sidebar';
import { LogOut } from 'lucide-react';
import { fmtDuration } from '../domain/format';
import { useAttention, useNotifySummary, useNow } from '../data/hooks';
import { useResource } from '../data/store';
import { uptimeSec } from '../data/snapshot';
import { href, type Route } from '../route';
import { Link } from '../router';
import { Hint } from '../ui/kit';
import { BrandMark } from '../ui/BrandMark';
import { Bell } from './Bell';
import { Crumbs } from './Crumbs';
import { CommandPalette } from './CommandPalette';
import { NAV, type BadgeKey } from './nav';
import { ThemeMenu } from './ThemeMenu';

export function AppShell({
  route,
  session,
  onLogout,
  children,
}: {
  route: Route;
  session: { local: boolean; username: string | null };
  onLogout: () => void;
  children: ReactNode;
}) {
  const { attention, services, info, error } = useAttention();
  // The address book row count only shows once the page has loaded it
  const ports = useResource<{ rows: { isDefault: boolean; listening: boolean }[] }>('ports', 60_000);
  const notify = useNotifySummary();
  const now = useNow(30_000);
  const online = services.filter((s) => s.online).length;

  const badges = useMemo<Record<BadgeKey, ReactNode>>(() => {
    const errors = attention.filter((i) => i.level === 'error').length;
    const toAlienate = ports.data?.rows.filter((r) => r.isDefault && r.listening).length ?? 0;
    return {
      services:
        errors > 0 ? <Badge variant="destructive" className="h-5 px-1.5">{errors}</Badge> : services.length > 0 ? `${online}/${services.length}` : null,
      ports: toAlienate > 0 ? <Badge variant="outline" dot="warning" className="h-5 px-1.5">{toAlienate}</Badge> : null,
      unread: notify && notify.unread > 0 ? <Badge variant="secondary" className="h-5 px-1.5">{notify.unread > 99 ? '99+' : notify.unread}</Badge> : null,
    };
  }, [attention, services.length, online, ports.data, notify]);

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon" variant="inset">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" asChild>
                <Link to={href({ page: 'services' })}>
                  <BrandMark className="size-8" />
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="truncate font-semibold">HX-Webx</span>
                    <span className="truncate text-xs text-muted-foreground">本机服务, 名字代替端口{info ? ` · v${info.version}` : ''}</span>
                  </span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {NAV.map((item) => {
                  const badge = item.badge ? badges[item.badge] : null;
                  return (
                    <SidebarMenuItem key={item.to}>
                      <SidebarMenuButton asChild isActive={item.match(route)} tooltip={item.label}>
                        <Link to={item.to}>
                          <item.icon />
                          <span>{item.label}</span>
                        </Link>
                      </SidebarMenuButton>
                      {badge !== null && badge !== undefined && <SidebarMenuBadge>{badge}</SidebarMenuBadge>}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <div className="px-2 text-xs leading-relaxed text-muted-foreground group-data-[collapsible=icon]:hidden">
            <div>面板已运行 {fmtDuration(uptimeSec(info?.startedAt, now))}</div>
            <div>{session.local ? '本机 (免登录)' : `已登录: ${session.username ?? '—'}`}</div>
          </div>
          {!session.local && (
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton onClick={onLogout} tooltip="退出登录">
                  <LogOut />
                  <span>退出登录</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          )}
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur md:rounded-t-xl">
          <SidebarTrigger />
          <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
          <Crumbs route={route} />
          <div className="ml-auto flex items-center gap-1.5">
            <CommandPalette />
            {error ? (
              <Hint text={error}>
                <Badge variant="outline" dot="destructive">服务端不可达</Badge>
              </Hint>
            ) : (
              <Badge variant="outline" dot="success" live className="hidden sm:inline-flex">
                {online}/{services.length} 在线
              </Badge>
            )}
            <Bell attention={attention} notify={notify} />
            <ThemeMenu />
          </div>
        </header>
        <div className="mx-auto flex w-full max-w-[1600px] min-w-0 flex-1 flex-col gap-4 p-4 md:p-6">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
