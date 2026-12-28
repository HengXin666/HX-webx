// Auth gate, shell and the route switch
import { lazy, Suspense } from 'react';
import { Spin } from '@hx/ui/ui/spin';
import { useAuth } from './data/auth';
import { LoginPage } from './pages/LoginPage';
import { ServiceDetail } from './pages/services/ServiceDetail';
import { ServicesPage } from './pages/services/ServicesPage';
import type { Route } from './route';
import { useLocation } from './router';
import { AppShell } from './shell/AppShell';
import { Loading } from './ui/kit';

const AddressBookPage = lazy(() => import('./pages/ports/AddressBookPage').then((m) => ({ default: m.AddressBookPage })));
const ChannelEditorPage = lazy(() => import('./pages/notifications/ChannelEditor').then((m) => ({ default: m.ChannelEditorPage })));
const EventsPage = lazy(() => import('./pages/events/EventsPage').then((m) => ({ default: m.EventsPage })));
const SettingsPage = lazy(() => import('./pages/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })));

function Page({ route, session, onLogout }: { route: Route; session: { local: boolean; username: string | null }; onLogout: () => void }) {
  switch (route.page) {
    case 'services':
    case 'service-new':
      return <ServicesPage registering={route.page === 'service-new'} />;
    case 'service':
      return <ServiceDetail key={route.name} name={route.name} tab={route.tab} />;
    case 'ports':
      return <AddressBookPage />;
    case 'events':
      return <EventsPage tab={route.tab} />;
    case 'notify-channel':
      return <ChannelEditorPage key={route.id} id={route.id} />;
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
