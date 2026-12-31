// Desktop discovery on a fake host tree: menu entries, AppImages, installed units, icons
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Discovery, splitExec, appImageBase } from '../dist/apps/discover.js';
import { registeredAs } from '../dist/routes/apps.js';

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name, extra); } };

t('exec drops field codes and honours quotes', JSON.stringify(splitExec('"/home/hx/Apps/BotArk.AppImage" %U --x "a b"')) === JSON.stringify(['/home/hx/Apps/BotArk.AppImage', '--x', 'a b']));
t('versioned AppImage shares its base with the symlink', appImageBase('HX-Pxy-0.3.23-x86_64.AppImage') === appImageBase('HX-Pxy.AppImage'));
t('version with a release suffix collapses too', appImageBase('HX-MiteMite-0.1.0-r20-x86_64.AppImage') === 'hx-mitemite');

const root = mkdtempSync(join(tmpdir(), 'hx-webx-disc-'));
try {
  const home = '/home/hx';
  const put = (p, text = '') => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); };
  const apps = `${home}/Apps`;
  const desk = `${home}/.local/share/applications`;
  const units = `${home}/.config/systemd/user`;
  put(`${apps}/HX-Island.AppImage`);
  put(`${desk}/hx-island.desktop`, `[Desktop Entry]\nType=Application\nName=HX-Island\nExec=${apps}/HX-Island.AppImage\nTryExec=${apps}/HX-Island.AppImage\nIcon=hx-island\nNoDisplay=true\n`);
  put(`${units}/hx-island.service`, `[Unit]\nDescription=HX-Island\n[Service]\nExecStart=${apps}/HX-Island.AppImage\nRestart=on-failure\n[Install]\nWantedBy=graphical-session.target\n`);
  put(`${apps}/HX-Hako.AppImage`);
  put(`${desk}/hx-hako.desktop`, `[Desktop Entry]\nType=Application\nName=HX-Hako\nExec=${apps}/HX-Hako.AppImage\nIcon=hx-hako\n[Desktop Action new]\nExec=/usr/bin/other\n`);
  put(`${home}/.local/share/icons/hicolor/256x256/apps/hx-hako.png`, 'png');
  put(`${apps}/HX-Pxy-0.3.22-x86_64.AppImage`);
  put(`${apps}/HX-Pxy-0.3.23-x86_64.AppImage`);
  symlinkSync(join(root, `${apps}/HX-Pxy-0.3.23-x86_64.AppImage`), join(root, `${apps}/HX-Pxy.AppImage`));
  put(`${apps}/BotArk-1.13.30-x86_64.AppImage`);
  put(`${apps}/BotArk-1.13.31-x86_64.AppImage`);
  symlinkSync(join(root, `${apps}/BotArk-1.13.31-x86_64.AppImage`), join(root, `${apps}/BotArk.AppImage`));
  put(`${desk}/botark.desktop`, `[Desktop Entry]\nType=Application\nName=BotArk\nExec="${apps}/BotArk.AppImage" %U\nIcon=botark\n`);
  put(`${desk}/org.kde.foo.desktop`, `[Desktop Entry]\nType=Application\nName=Foo\nExec=/usr/bin/foo\n`);
  put(`${desk}/hx-gone.desktop`, `[Desktop Entry]\nType=Application\nName=HX-Gone\nExec=${apps}/HX-Gone.AppImage\nTryExec=${apps}/HX-Gone.AppImage\n`);
  put(`${units}/hx-tokeid.service`, `[Unit]\nDescription=HX Tokei window time daemon\n[Service]\nExecStart=${home}/.local/share/hx-tokei/app/AppRun daemon\n`);
  put(`${units}/hx-webx-guard.service`, `[Unit]\nDescription=guard\n[Service]\nExecStart=/bin/true\n`);
  put(`${units}/hx-erabu-fallback.service`, `[Unit]\nDescription=fb\n[Service]\nExecStart=/bin/true\n`);

  const items = new Discovery({ home, hostRoot: root }).scan();
  const by = (k) => items.find((i) => i.key === k);
  const island = by(`${desk}/hx-island.desktop`);
  t('menu entry whose program has an installed unit uses that unit', island?.runner.type === 'unit' && island.runner.unit === 'hx-island.service', JSON.stringify(island));
  t('hidden entries are still offered, flagged hidden', island?.hidden === true);
  const hako = by(`${desk}/hx-hako.desktop`);
  t('plain AppImage entry runs as a transient unit', hako?.runner.type === 'transient' && hako.runner.exec[0] === `${apps}/HX-Hako.AppImage`);
  t('icon is resolved from the hicolor theme', hako?.icon === `${home}/.local/share/icons/hicolor/256x256/apps/hx-hako.png`);
  t('desktop actions do not override the main Exec', hako?.exec.length === 1);
  t('desktop id comes from the file name', hako?.desktopId === 'hx-hako' && hako.kind === 'desktop');
  const pxy = items.filter((i) => i.key.includes('HX-Pxy'));
  t('versioned AppImages without an entry collapse to the symlink', pxy.length === 1 && pxy[0].key === `${apps}/HX-Pxy.AppImage`, JSON.stringify(pxy.map((p) => p.key)));
  t('older BotArk copy is covered by the entry for its symlink', !items.some((i) => i.key.includes('BotArk-1.13.30')) && by(`${desk}/botark.desktop`));
  t('non-HX system program is not offered', !by(`${desk}/org.kde.foo.desktop`));
  t('entry whose TryExec is missing is skipped', !by(`${desk}/hx-gone.desktop`));
  const tokei = by('unit:hx-tokeid.service');
  t('unclaimed hx unit is offered as a service', tokei?.kind === 'service' && tokei.title === 'HX Tokei window time daemon');
  t('webx and fallback units are never offered', !by('unit:hx-webx-guard.service') && !by('unit:hx-erabu-fallback.service'));
  t('a claimed unit is not offered twice', !by('unit:hx-island.service'));
  t('registeredAs matches by desktop id', registeredAs(hako, [{ id: 'x', desktopId: 'hx-hako', runner: { type: 'transient', exec: ['/other'] } }])?.id === 'x');
  t('registeredAs matches by unit', registeredAs(island, [{ id: 'y', runner: { type: 'unit', unit: 'hx-island.service' } }])?.id === 'y');
  t('registeredAs is empty for a new app', registeredAs(tokei, []) === undefined);
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
