// 面板页面 URL 的判据测试（用户 2026-10-09: 每个页面都应该有一个 url, 不然我无法直接跳转）。
//
// 为什么单独测: 「刷新回到总览」这类毛病在手工点几下时看不出来 —— 只有把地址
// 粘进新标签、按刷新、按后退键才会暴露。把 parse/build 写成纯函数就是为了能这样
// 断言, 不必真的去改 window.location。
import { parseLocation, buildHref } from '../src/route.ts';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

console.log('① 地址 → 页面');
t('/ 落总览', parseLocation('/', '').tab === 'overview');
t('/overview 落总览', parseLocation('/overview', '').tab === 'overview');
t('/services 落全部服务（内部 id 是 all, 对外不叫 /all）', parseLocation('/services', '').tab === 'all');
t('/groups 落分组视图', parseLocation('/groups', '').tab === 'groups');
t('/autostart 落自启动', parseLocation('/autostart', '').tab === 'autostart');
t('/reminders 落定时提醒', parseLocation('/reminders', '').tab === 'reminders');
t('/ops 落运维', parseLocation('/ops', '').tab === 'ops');
// 手改地址打成 /nope: 给一个能用的页面, 而不是一堆红色报错
t('未知路径落回总览', parseLocation('/nope', '').tab === 'overview');
t('空路径落总览', parseLocation('', '').tab === 'overview');
// 只认第一段: 以后页面下再挂子路径不会被误判成别的页面
t('只认路径第一段', parseLocation('/ops/events', '').tab === 'ops');

console.log('①-b 未知路径要能被认出来（否则地址栏会一直写着 /nope 装成真页面）');
t('/nope 不是已知页面', parseLocation('/nope', '').canonical === false);
t('/overview 是已知页面', parseLocation('/overview', '').canonical === true);
t('/ops 是已知页面', parseLocation('/ops', '').canonical === true);
t('/ 是已知页面（根等价于总览, 不该被判成未知）', parseLocation('/', '').canonical === true);
t('/ops/events 是已知页面（子路径认第一段）', parseLocation('/ops/events', '').canonical === true);

console.log('② 搜索词进地址');
t('?q= 能解析出来', parseLocation('/services', '?q=gh').q === 'gh');
t('没有 q 时是空串', parseLocation('/services', '').q === '');
t('q 是空值时是空串', parseLocation('/services', '?q=').q === '');
t('URL 编码的 q 能还原', parseLocation('/services', '?q=%E6%9C%8D%E5%8A%A1').q === '服务');

console.log('③ 页面 → 地址（与 ① 必须互为逆运算, 否则刷新会漂页）');
const cases = [
  ['/overview', 'overview'], ['/services', 'all'], ['/groups', 'groups'],
  ['/autostart', 'autostart'], ['/reminders', 'reminders'], ['/ops', 'ops'],
];
for (const [path, tab] of cases) {
  const href = buildHref(tab);
  const back = parseLocation(href, '');
  t(`${tab} → ${path} 且能解析回来`, href === path && back.tab === tab);
}
t('带空格的 q 会被编码', buildHref('all', 'gh pool') === '/services?q=gh%20pool');
t('q 为空时不留空 ?q=', buildHref('all', '') === '/services');
t('q 只含空格时也不留', buildHref('all', '   ') === '/services');
t('带 q 的地址能整条解析回来', (() => {
  const href = buildHref('all', 'gh-pool');
  const back = parseLocation(href.split('?')[0], '?' + href.split('?')[1]);
  return back.tab === 'all' && back.q === 'gh-pool';
})());

console.log('④ 每个页面都有互不相同的地址（有重复就说明有页面跳不到）');
const hrefs = cases.map(([, tab]) => buildHref(tab));
t('6 个页面 6 个不同地址', new Set(hrefs).size === hrefs.length);
t('所有地址都以 / 开头（相对根, 换域名也能用）', hrefs.every((h) => h.startsWith('/')));
// 「每页都有 URL」这件事的反面: 任何页面都不许退化成裸根路径 —— 那样刷新就回总览了
t('没有页面退化成裸 /', hrefs.every((h) => h !== '/'));

console.log('⑤ 换页面不带走搜索词（实测: q 曾一路粘到 /ops 上, 而运维页没有列表）');
// 切页丢 q 是 navigate 的行为, 这里验的是它落成什么地址: 落在没有列表的页面上时,
// 那个地址必须是不带 q 的干净地址, 复制出去才不会带一段无意义的尾巴。
t('运维页的干净地址不带 q', buildHref('ops') === '/ops');
t('总览页的干净地址不带 q', buildHref('overview') === '/overview');
// 列表页带 q 则必须保留 —— 那是搜索态直达的全部意义
t('列表页带 q 时保留', buildHref('all', 'gh-pool') === '/services?q=gh-pool');
t('分组页带 q 时保留', buildHref('groups', 'gh') === '/groups?q=gh');

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
