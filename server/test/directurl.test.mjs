// 服务「直连地址」的判据测试（用户 2026-10-09: 服务组里每条服务项点了要打开它
// 自己的网页, 而不是面板的 /proxy/ 映射）。
//
// 为什么单独测: 这个地址是**拼给用户**的, 拼错的表现是「点开是 000 连不上」,
// 而用户会误判成「面板的代理坏了」。判据必须能被断言, 不能只靠肉眼看。
import { serviceDirectUrl } from '../dist/processUtils.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

console.log('① 回环 host 归一成 localhost');
t('127.0.0.1 → localhost', serviceDirectUrl({ host: '127.0.0.1', port: 28218, protocol: 'http' }) === 'http://localhost:28218/');
t('::1 → localhost（否则会拼出 http://::1:28218/ 这种非法 URL）', serviceDirectUrl({ host: '::1', port: 28218, protocol: 'http' }) === 'http://localhost:28218/');
t('[::1] → localhost', serviceDirectUrl({ host: '[::1]', port: 28218, protocol: 'http' }) === 'http://localhost:28218/');
t('localhost 保持 localhost', serviceDirectUrl({ host: 'localhost', port: 3000, protocol: 'http' }) === 'http://localhost:3000/');

console.log('② 非回环原样保留（局域网 / 容器名都指名道姓, 归一会把地址改错）');
t('192.168.1.9 原样', serviceDirectUrl({ host: '192.168.1.9', port: 8080, protocol: 'http' }) === 'http://192.168.1.9:8080/');
t('域名原样', serviceDirectUrl({ host: 'panel.internal', port: 80, protocol: 'http' }) === 'http://panel.internal:80/');
t('https 协议保留', serviceDirectUrl({ host: 'example.com', port: 443, protocol: 'https' }) === 'https://example.com:443/');

console.log('③ 子路径处理');
t('带子路径时补上并加尾斜杠', serviceDirectUrl({ host: '127.0.0.1', port: 5173, protocol: 'http', path: '/admin' }) === 'http://localhost:5173/admin/');
t('path 为 / 时不重复斜杠', serviceDirectUrl({ host: '127.0.0.1', port: 5173, protocol: 'http', path: '/' }) === 'http://localhost:5173/');
t('path 缺省等价于根', serviceDirectUrl({ host: '127.0.0.1', port: 5173, protocol: 'http' }) === 'http://localhost:5173/');

console.log('④ 与「服务端自己发请求用的候选列表」不是一回事');
// serviceBaseUrls() 要逐个试连通, 所以保留 v4/v6 两形态; 这份是拼给人看的, 只能出一个结果。
t('回环地址只出一个结果（不返回候选列表）', typeof serviceDirectUrl({ host: '127.0.0.1', port: 1, protocol: 'http' }) === 'string');
t('结果里不出现 IPv6 方括号写法', !serviceDirectUrl({ host: '::1', port: 1, protocol: 'http' }).includes('['));

console.log('⑤ 是服务自己的网页, 不是面板代理页');
const direct = serviceDirectUrl({ host: '127.0.0.1', port: 28218, protocol: 'http' });
t('不含 /proxy/', !direct.includes('/proxy/'));
t('带协议前缀, 可直接粘进浏览器', /^https?:\/\//.test(direct));

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
