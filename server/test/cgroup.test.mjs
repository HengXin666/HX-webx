// Whether a managed service left the panel's cgroup, as the panel reads it from /proc in a container and on the host
import { classifyCgroup } from '../dist/cgroup.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const panelInContainer = '0::/\n';
const scope = '/../../user.slice/user-1000.slice/user@1000.service/app.slice/hxwebx-hxoa-myabxl0d.scope';

const escaped = classifyCgroup(`0::${scope}\n`, panelInContainer);
t('container: a service in its own hxwebx scope is escaped', escaped.status === 'escaped');
t('container: the escaped path is kept as read', escaped.path === scope);

t('container: a service in the panel cgroup is trapped', classifyCgroup('0::/\n', panelInContainer).status === 'trapped');
t('container: a service in a child of the panel cgroup is trapped', classifyCgroup('0::/child\n', panelInContainer).status === 'trapped');

const panelOnHost = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/hx-webx.service\n';
t('host: same cgroup as the panel is trapped',
  classifyCgroup(panelOnHost, panelOnHost).status === 'trapped');
t('host: a subtree of the panel is trapped',
  classifyCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/hx-webx.service/sub\n', panelOnHost).status === 'trapped');
t('host: a sibling hxwebx scope is escaped',
  classifyCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/hxwebx-a-1.scope\n', panelOnHost).status === 'escaped');
t('host: a name that only shares a prefix is not the panel subtree',
  classifyCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/hx-webx.service-other\n', panelOnHost).status === 'escaped');

t('unreadable service /proc is unknown, not trapped', classifyCgroup(null, panelInContainer).status === 'unknown');
t('unreadable panel /proc is unknown', classifyCgroup(`0::${scope}\n`, null).status === 'unknown');
t('cgroup v1 only content is unknown', classifyCgroup('12:pids:/docker/abc\n1:name=systemd:/docker/abc\n', panelInContainer).status === 'unknown');
t('hybrid v1+v2 content uses the v2 line',
  classifyCgroup(`12:pids:/x\n0::${scope}\n`, '1:name=systemd:/\n0::/\n').status === 'escaped');

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
