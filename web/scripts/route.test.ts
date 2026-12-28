// Every page has an address: parse and build must be inverses, legacy and unknown paths must be flagged for rewrite
declare const process: { exit(code: number): never };
import { href, parsePath, pathOf, type Route } from '../src/route.ts';

let pass = 0;
let fail = 0;
const t = (name: string, cond: boolean) => {
  if (cond) pass++;
  else fail++;
  console.log(cond ? '  OK  ' : '  FAIL', name);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

console.log('1. every page round-trips');
const pages: Route[] = [
  { page: 'services' },
  { page: 'service-new' },
  { page: 'service', name: 'gh-pool', tab: 'overview' },
  { page: 'service', name: 'gh-pool', tab: 'logs' },
  { page: 'service', name: 'gh-pool', tab: 'config' },
  { page: 'service', name: 'gh-pool', tab: 'resources' },
  { page: 'service', name: 'gh-pool', tab: 'events' },
  { page: 'ports' },
  { page: 'events', tab: 'all' },
  { page: 'events', tab: 'inbox' },
  { page: 'settings', section: 'general' },
  { page: 'settings', section: 'notifications' },
  { page: 'settings', section: 'credentials' },
  { page: 'settings', section: 'ai' },
  { page: 'settings', section: 'about' },
  { page: 'notify-channel', id: 'desktop' },
  { page: 'notify-channel', id: 'new' },
];
for (const r of pages) {
  const p = parsePath(pathOf(r));
  t(`${pathOf(r)} parses back and is canonical`, same(p.route, r) && p.canonical);
}

console.log('2. legacy, unknown and incomplete paths are rewritten');
const rewrite = (from: string, to: string) => {
  const p = parsePath(from);
  t(`${from} -> ${to}`, !p.canonical && pathOf(p.route) === to);
};
rewrite('/', '/services');
rewrite('/overview', '/services');
rewrite('/nope', '/services');
rewrite('/groups/jungle', '/services');
rewrite('/autostart', '/services');
rewrite('/reminders', '/services');
rewrite('/services/x', '/services/x/overview');
rewrite('/services/x/bogus', '/services/x/overview');
rewrite('/monitor/ports', '/ports');
rewrite('/monitor/resources', '/services');
rewrite('/monitor/watchdog', '/services');
rewrite('/events/all', '/events');
rewrite('/notifications/center', '/events/inbox');
rewrite('/notifications/channels', '/settings/notifications');
rewrite('/notifications/rules', '/settings/notifications');
rewrite('/notifications/channels/ntfy', '/settings/notifications/ntfy');
rewrite('/settings', '/settings/general');

console.log('3. names are encoded');
t('service names with dots survive', parsePath(pathOf({ page: 'service', name: 'a.b_c-1', tab: 'logs' })).route.page === 'service');
t('a broken escape does not throw', parsePath('/services/%E0%A4%A/overview').route.page === 'service');
const ch = parsePath(pathOf({ page: 'notify-channel', id: 'a b' }));
t('channel ids are encoded', ch.route.page === 'notify-channel' && ch.route.id === 'a b' && ch.canonical);

console.log('4. filters live in the query string');
t('filters are appended', href({ page: 'services' }, { q: 'gh pool' }) === '/services?q=gh+pool');
t('empty filters are dropped', href({ page: 'services' }, { q: '', state: undefined }) === '/services');
t('confirm dialogs live in the query', href({ page: 'service', name: 'x', tab: 'overview' }, { confirm: 'redeploy', target: 'x', pull: 1 }) === '/services/x/overview?confirm=redeploy&target=x&pull=1');
t('numbers are kept', href({ page: 'ports' }, { q: 8080 }) === '/ports?q=8080');

console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
