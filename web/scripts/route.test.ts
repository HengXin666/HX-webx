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
  { page: 'overview' },
  { page: 'services' },
  { page: 'service-new' },
  { page: 'service', name: 'gh-pool', tab: 'overview' },
  { page: 'service', name: 'gh-pool', tab: 'logs' },
  { page: 'service', name: 'gh-pool', tab: 'config' },
  { page: 'service', name: 'gh-pool', tab: 'resources' },
  { page: 'service', name: 'gh-pool', tab: 'events' },
  { page: 'groups' },
  { page: 'group-new' },
  { page: 'group', name: 'jungle' },
  { page: 'group-edit', name: 'jungle' },
  { page: 'monitor', tab: 'resources' },
  { page: 'monitor', tab: 'watchdog' },
  { page: 'monitor', tab: 'ports' },
  { page: 'events' },
  { page: 'notifications', tab: 'center' },
  { page: 'notifications', tab: 'channels' },
  { page: 'notifications', tab: 'rules' },
  { page: 'notifications', tab: 'quiet' },
  { page: 'notify-channel', id: 'desktop' },
  { page: 'notify-channel', id: 'new' },
  { page: 'notify-channel', id: 'ntfy-phone' },
  { page: 'autostart', tab: 'overview' },
  { page: 'autostart', tab: 'plan' },
  { page: 'autostart', tab: 'boots' },
  { page: 'autostart-boot', at: 1765300000000 },
  { page: 'reminders' },
  { page: 'reminder-new' },
  { page: 'reminder-edit', id: 'r1' },
  { page: 'settings', section: 'general' },
  { page: 'settings', section: 'credentials' },
  { page: 'settings', section: 'ai' },
  { page: 'settings', section: 'about' },
];
for (const r of pages) {
  const p = pathOf(r);
  const back = parsePath(p);
  t(`${p} parses back canonically`, same(back.route, r) && back.canonical);
}
t('all page paths are distinct', new Set(pages.map(pathOf)).size === pages.length);
t('no page is the bare root', pages.every((r) => pathOf(r) !== '/'));

console.log('2. rewrites');
const rewrite = (path: string, to: string) => {
  const p = parsePath(path);
  t(`${path} -> ${to}`, !p.canonical && pathOf(p.route) === to);
};
rewrite('/', '/overview');
rewrite('/nope', '/overview');
rewrite('/services/gh-pool', '/services/gh-pool/overview');
rewrite('/services/gh-pool/bogus', '/services/gh-pool/overview');
rewrite('/monitor', '/monitor/resources');
rewrite('/resources', '/monitor/resources');
rewrite('/ops', '/monitor/watchdog');
rewrite('/settings', '/settings/general');
rewrite('/reminders/r1', '/reminders');
rewrite('/overview/extra', '/overview');
rewrite('/notifications', '/notifications/center');
rewrite('/notifications/bogus', '/notifications/center');
rewrite('/notifications/channels/x/y', '/notifications/channels/x');
rewrite('/autostart/overview', '/autostart');
rewrite('/autostart/nope', '/autostart');
rewrite('/autostart/plan/extra', '/autostart/plan');
rewrite('/autostart/boots/abc', '/autostart/boots');
rewrite('/autostart/boots/0012', '/autostart/boots');
rewrite('/autostart/boots/1765300000000/x', '/autostart/boots/1765300000000');

console.log('3. names are encoded');
t('service names with dots survive', parsePath(pathOf({ page: 'service', name: 'a.b_c-1', tab: 'logs' })).route.page === 'service');
const odd = parsePath(pathOf({ page: 'group', name: 'x y' }));
t('encoded group names decode', odd.route.page === 'group' && odd.route.name === 'x y');
t('a broken escape does not throw', parsePath('/services/%E0%A4%A/overview').route.page === 'service');

t('the autostart root is the overview', pathOf({ page: 'autostart', tab: 'overview' }) === '/autostart');
const ch = parsePath(pathOf({ page: 'notify-channel', id: 'a b' }));
t('channel ids are encoded', ch.route.page === 'notify-channel' && ch.route.id === 'a b' && ch.canonical);
const boot = parsePath('/autostart/boots/1765300000000');
t('boot reports parse their timestamp', boot.route.page === 'autostart-boot' && boot.route.at === 1765300000000);

console.log('4. filters live in the query string');
t('filters are appended', href({ page: 'services' }, { q: 'gh pool', state: 'dead' }) === '/services?q=gh+pool&state=dead');
t('empty filters are dropped', href({ page: 'services' }, { q: '', state: undefined, group: null }) === '/services');
t('confirm dialogs live in the query', href({ page: 'service', name: 'x', tab: 'overview' }, { confirm: 'redeploy', target: 'x', pull: 1 }) === '/services/x/overview?confirm=redeploy&target=x&pull=1');
t('numbers are kept', href({ page: 'monitor', tab: 'ports' }, { port: 8080 }) === '/monitor/ports?port=8080');

console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
