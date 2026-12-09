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
  SidebarGroupLabel,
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
import { LogOut, Server } from 'lucide-react';
import { countByLevel, watchdogAlertCount } from '../domain/attention';
import { fmtDuration } from '../domain/format';
import { useAttention, useAutostartSummary, useNotifySummary, useNow, useReminders } from '../data/hooks';
import { uptimeSec } from '../data/snapshot';
import type { Route } from '../route';
import { Link } from '../router';
import { Hint } from '../ui/kit';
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
  const reminders = useReminders();
  const notify = useNotifySummary();
  const autostart = useAutostartSummary();
  const now = useNow(30_000);
  const online = services.filter((s) => s.online).length;

  const badges = useMemo<Record<BadgeKey, ReactNode>>(() => {
    const c = countByLevel(attention);
    const wd = watchdogAlertCount(attention);
    const auto = autostart?.planItems ?? 0;
    return {
      attention: c.error > 0 ? <Badge variant="destructive" className="h-5 px-1.5">{c.error}</Badge> : null,
      services: services.length > 0 ? `${online}/${services.length}` : null,
      watchdog: wd > 0 ? <Badge variant="destructive" className="h-5 px-1.5">{wd}</Badge> : null,
      unread: notify && notify.unread > 0 ? <Badge variant="secondary" className="h-5 px-1.5">{notify.unread > 99 ? '99+' : notify.unread}</Badge> : null,
      autostart: auto > 0 ? auto : null,
      reminders: reminders.data?.items.length || null,
    };
  }, [attention, services.length, online, reminders.data, notify, autostart]);

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon" variant="inset">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" asChild>
                <Link to="/overview">
                  <span className="grid size-8 place-items-center rounded-lg bg-brand text-brand-foreground">
                    <Server className="size-4" />
                  </span>
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="truncate font-semibold">HX-Webx</span>
                    <span className="truncate text-xs text-muted-foreground">本机部署与监控{info ? ` · v${info.version}` : ''}</span>
                  </span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          {NAV.map((section, i) => (
            <SidebarGroup key={i}>
              {section.label && <SidebarGroupLabel>{section.label}</SidebarGroupLabel>}
              <SidebarGroupContent>
                <SidebarMenu>
                  {section.items.map((item) => {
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
          ))}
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
