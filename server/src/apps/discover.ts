/**
 * Desktop app discovery: user .desktop entries, AppImages under ~/Apps, and installed user units whose
 * ExecStart is the same program. Read-only file reads on the host, no exec.
 * See .agents/notes/implemented/feature/2027-01-01-launcher-desktop-discovery.md
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseAppId, type AppId, type AppKind, type Runner } from './types.js';

export interface DiscoveredApp {
  /** Stable import key: the .desktop path, or the AppImage path when no entry exists */
  key: string;
  suggestedId: AppId;
  kind: AppKind;
  title: string;
  desktopId: string | null;
  desktopFile: string | null;
  exec: string[];
  /** Absolute host path of the best icon found */
  icon: string | null;
  runner: Runner;
  hidden: boolean;
}

export interface DiscoverRoots {
  /** Host home, as host paths */
  home: string;
  /** Prefix to read host files from this process (/proc/1/root in the container) */
  hostRoot: string;
}

const ICON_SIZES = ['scalable', '512x512', '256x256', '192x192', '128x128', '96x96', '64x64', '48x48'];
const ICON_EXT = ['.svg', '.png'];
export const ICON_FILE_RE = /\.(svg|png|xpm|ico|jpg|jpeg|webp)$/i;

/** Desktop Exec value to argv: quotes honoured, field codes (%f, %U ...) dropped */
export function splitExec(value: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  let had = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === '"') {
      quoted = !quoted;
      had = true;
    } else if (c === '\\' && quoted && i + 1 < value.length) cur += value[++i];
    else if (/\s/.test(c) && !quoted) {
      if (had || cur) out.push(cur);
      cur = '';
      had = false;
    } else cur += c;
  }
  if (had || cur) out.push(cur);
  return out.filter((a) => !/^%[a-zA-Z]$/.test(a)).map((a) => a.replace(/%%/g, '%'));
}

export function parseDesktop(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let inMain = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inMain = line === '[Desktop Entry]';
      continue;
    }
    if (!inMain || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** HX-Pxy-0.3.23-x86_64.AppImage and HX-Pxy.AppImage are the same program */
export function appImageName(file: string): string {
  return basename(file)
    .replace(/\.AppImage$/i, '')
    .replace(/[-_]x86_64$/i, '')
    .replace(/[-_]v?\d+(\.\d+)*([-_.][\w]+)*$/i, '');
}

export function appImageBase(file: string): string {
  return appImageName(file).toLowerCase();
}

export function slug(raw: string): AppId {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^[^a-z0-9]+|-+$/g, '')
    .slice(0, 63);
  return parseAppId(s) ?? ('app' as AppId);
}

/** Units that belong to webx itself, test rigs and fallbacks, never offered as apps */
const UNIT_SKIP_RE = /^(hx-webx|hx-agent-test)|-fallback\.service$/;

export class Discovery {
  private unitInfo = new Map<string, { description: string }>();

  constructor(private roots: DiscoverRoots) {}

  private h(p: string): string {
    return this.roots.hostRoot ? `${this.roots.hostRoot}${p}` : p;
  }

  private list(dir: string): string[] {
    try {
      return readdirSync(this.h(dir)).map((f) => join(dir, f));
    } catch {
      return [];
    }
  }

  /** Host path with symlinks resolved inside the host view */
  private real(p: string): string {
    try {
      const r = realpathSync(this.h(p));
      return this.roots.hostRoot && r.startsWith(this.roots.hostRoot) ? r.slice(this.roots.hostRoot.length) : r;
    } catch {
      return p;
    }
  }

  resolveIcon(name: string | undefined): string | null {
    if (!name) return null;
    if (name.startsWith('/')) return existsSync(this.h(name)) ? name : null;
    const home = this.roots.home;
    const themes = [`${home}/.local/share/icons/hicolor`, '/usr/share/icons/hicolor'];
    for (const theme of themes) {
      for (const size of ICON_SIZES) {
        for (const ext of ICON_EXT) {
          const p = `${theme}/${size}/apps/${name}${ext}`;
          if (existsSync(this.h(p))) return p;
        }
      }
    }
    for (const dir of [`${home}/.local/share/pixmaps`, '/usr/share/pixmaps', `${home}/.local/share/icons`]) {
      for (const ext of [...ICON_EXT, '.xpm']) if (existsSync(this.h(`${dir}/${name}${ext}`))) return `${dir}/${name}${ext}`;
    }
    return null;
  }

  /** argv with the program's symlinks resolved, so a unit and a menu entry for the same command compare equal */
  private argvKey(argv: string[]): string {
    return JSON.stringify([this.real(argv[0]!), ...argv.slice(1)]);
  }

  /** Installed user units keyed by their exact command line, plus their descriptions */
  private unitsByProgram(): Map<string, string> {
    const map = new Map<string, string>();
    this.unitInfo = new Map();
    for (const file of this.list(`${this.roots.home}/.config/systemd/user`)) {
      if (!file.endsWith('.service') || file.includes('@')) continue;
      let text: string;
      try {
        text = readFileSync(this.h(file), 'utf-8');
      } catch {
        continue;
      }
      const m = /^ExecStart=[-@:+!]*(.+)$/m.exec(text);
      const argv = m ? splitExec(m[1]!) : [];
      const desc = /^Description=(.+)$/m.exec(text)?.[1]?.trim();
      this.unitInfo.set(basename(file), { description: desc ?? basename(file, '.service') });
      if (argv[0]?.startsWith('/')) map.set(this.argvKey(argv), basename(file));
    }
    return map;
  }

  /** hx-archguard-agent.service looks for hx-archguard-agent, then hx-archguard */
  private unitIcon(unit: string): string | null {
    const parts = unit.replace(/\.service$/, '').split('-');
    for (let n = parts.length; n >= 2; n--) {
      const icon = this.resolveIcon(parts.slice(0, n).join('-'));
      if (icon) return icon;
    }
    return null;
  }

  private isAppImage(p: string): boolean {
    return /\.AppImage$/i.test(p);
  }

  scan(): DiscoveredApp[] {
    const home = this.roots.home;
    const appsDir = `${home}/Apps`;
    const units = this.unitsByProgram();
    const out: DiscoveredApp[] = [];
    const covered = new Set<string>();
    const runnerFor = (exec: string[]): Runner => {
      const unit = units.get(this.argvKey(exec));
      return unit ? { type: 'unit', unit } : { type: 'transient', exec, restart: 'no', restartSec: 2 };
    };

    for (const file of this.list(`${home}/.local/share/applications`).sort()) {
      if (!file.endsWith('.desktop')) continue;
      let entry: Record<string, string>;
      try {
        entry = parseDesktop(readFileSync(this.h(file), 'utf-8'));
      } catch {
        continue;
      }
      if (entry.Type !== 'Application' || entry.Hidden === 'true' || !entry.Exec) continue;
      const exec = splitExec(entry.Exec);
      const prog = exec[0];
      if (!prog?.startsWith('/')) continue;
      const desktopId = basename(file, '.desktop');
      const isOurs = this.isAppImage(prog) || prog.startsWith(`${appsDir}/`) || /^hx/i.test(desktopId) || /^hx/i.test(entry.Name ?? '');
      if (!isOurs) continue;
      if (entry.TryExec && !existsSync(this.h(entry.TryExec))) continue;
      covered.add(this.real(prog));
      out.push({
        key: file,
        suggestedId: slug(entry.Name ?? desktopId),
        kind: 'desktop',
        title: entry['Name[zh_CN]'] ?? entry.Name ?? desktopId,
        desktopId,
        desktopFile: file,
        exec,
        icon: this.resolveIcon(entry.Icon),
        runner: runnerFor(exec),
        hidden: entry.NoDisplay === 'true',
      });
    }

    // AppImages with no menu entry; versioned copies collapse onto the newest, a symlink wins as the stable name
    const loose = new Map<string, { path: string; mtime: number; link: boolean }>();
    for (const p of this.list(appsDir)) {
      if (!this.isAppImage(p) || covered.has(this.real(p))) continue;
      let link = false;
      let mtime = 0;
      try {
        link = lstatSync(this.h(p)).isSymbolicLink();
        mtime = statSync(this.h(p)).mtimeMs;
      } catch {
        continue;
      }
      const base = appImageBase(p);
      const prev = loose.get(base);
      if (!prev || (link && !prev.link) || (link === prev.link && mtime > prev.mtime)) loose.set(base, { path: p, mtime, link });
    }
    for (const { path } of loose.values()) {
      if ([...covered].some((c) => appImageBase(c) === appImageBase(path))) continue;
      const title = appImageName(path) || basename(path);
      out.push({
        key: path,
        suggestedId: slug(appImageBase(path)),
        kind: 'desktop',
        title,
        desktopId: null,
        desktopFile: null,
        exec: [path],
        icon: this.resolveIcon(appImageBase(path)),
        runner: runnerFor([path]),
        hidden: false,
      });
    }
    // Installed hx-* units no menu entry or AppImage claimed: daemons such as hx-tokeid
    const claimed = new Set(out.flatMap((d) => (d.runner.type === 'unit' ? [d.runner.unit] : [])));
    for (const [unit, info] of this.unitInfo) {
      if (!/^hx-/.test(unit) || UNIT_SKIP_RE.test(unit) || claimed.has(unit)) continue;
      out.push({
        key: `unit:${unit}`,
        suggestedId: slug(unit.replace(/\.service$/, '')),
        kind: 'service',
        title: info.description,
        desktopId: null,
        desktopFile: null,
        exec: [],
        icon: this.unitIcon(unit),
        runner: { type: 'unit', unit },
        hidden: false,
      });
    }
    return out;
  }
}
