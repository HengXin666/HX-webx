// Auth gate, shell and the route switch
import { lazy, Suspense } from 'react';
import { Spin } from '@hx/ui/ui/spin';
import { useAuth } from './data/auth';
import { GroupDetail, GroupsPage } from './pages/groups/GroupsPage';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/overview/OverviewPage';
import { ServiceDetail } from './pages/services/ServiceDetail';
import { ServicesPage } from './pages/services/ServicesPage';
import type { Route } from './route';
import { useLocation } from './router';
import { AppShell } from './shell/AppShell';
import { Loading } from './ui/kit';

const ResourcesPage = lazy(() => import('./pages/monitor/ResourcesPage'));
const AutostartPage = lazy(() => import('./pages/autostart/AutostartPage').then((m) => ({ default: m.AutostartPage })));
const BootDetail = lazy(() => import('./pages/autostart/BootsTab').then((m) => ({ default: m.BootDetail })));
const ChannelEditorPage = lazy(() => import('./pages/notifications/ChannelEditor').then((m) => ({ default: m.ChannelEditorPage })));
const EventsPage = lazy(() => import('./pages/events/EventsPage').then((m) => ({ default: m.EventsPage })));
const NotificationsPage = lazy(() => import('./pages/notifications/NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const PortsPage = lazy(() => import('./pages/monitor/PortsPage').then((m) => ({ default: m.PortsPage })));
const WatchdogPage = lazy(() => import('./pages/monitor/WatchdogPage').then((m) => ({ default: m.WatchdogPage })));
const RemindersPage = lazy(() => import('./pages/reminders/RemindersPage').then((m) => ({ default: m.RemindersPage })));
const SettingsPage = lazy(() => import('./pages/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })));

function Page({ route, session, onLogout }: { route: Route; session: { local: boolean; username: string | null }; onLogout: () => void }) {
  switch (route.page) {
    case 'overview':
      return <OverviewPage />;
    case 'services':
    case 'service-new':
      return <ServicesPage registering={route.page === 'service-new'} />;
    case 'service':
      return <ServiceDetail key={route.name} name={route.name} tab={route.tab} />;
    case 'groups':
    case 'group-new':
      return <GroupsPage creating={route.page === 'group-new'} />;
    case 'group':
    case 'group-edit':
      return <GroupDetail key={route.name} name={route.name} editing={route.page === 'group-edit'} />;
    case 'monitor':
      if (route.tab === 'watchdog') return <WatchdogPage />;
      if (route.tab === 'ports') return <PortsPage />;
      return <ResourcesPage />;
    case 'events':
      return <EventsPage />;
    case 'notifications':
      return <NotificationsPage tab={route.tab} />;
    case 'notify-channel':
      return <ChannelEditorPage key={route.id} id={route.id} />;
    case 'autostart':
      return <AutostartPage tab={route.tab} />;
    case 'autostart-boot':
      return <BootDetail at={route.at} />;
    case 'reminders':
    case 'reminder-new':
    case 'reminder-edit':
      return <RemindersPage route={route} />;
    case 'settings':
      return <SettingsPage section={route.section} session={session} onLogout={onLogout} />;
  }
}

export default function App() {
  const auth = useAuth();
  const { route } = useLocation();
  if (auth.authenticated === false) return <LoginPage onLogin={auth.login} />;
  if (auth.authenticated === null) {
    return (
      <div className="grid min-h-svh place-items-center text-sm text-muted-foreground">
        <Spin label="正在检查登录状态" />
      </div>
    );
  }
  const session = { local: auth.local, username: auth.username };
  const logout = () => void auth.logout();
  return (
    <AppShell route={route} session={session} onLogout={logout}>
      <Suspense fallback={<Loading rows={4} />}>
        <Page route={route} session={session} onLogout={logout} />
      </Suspense>
    </AppShell>
  );
}
