// Host-level autostart status: will the panel itself come back after a reboot; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import { existsSync } from 'node:fs';
import { runHostCommand } from './hostExec.js';
import type { HostContext } from './launcher.js';
import type { HostAutostartStatus } from './types.js';

const CACHE_MS = 60_000;
const PROBE_TIMEOUT_MS = 5000;
const RESTARTING_POLICIES = new Set(['always', 'unless-stopped']);

export class HostAutostartProbe {
  private cached: HostAutostartStatus | null = null;

  constructor(
    private host: HostContext,
    private opts: { panelAutostart: boolean; containerName: string },
  ) {}

  private async sh(command: string): Promise<string> {
    const r = await runHostCommand(this.host, { workdir: '/', command, timeoutMs: PROBE_TIMEOUT_MS, label: 'probe' });
    return (r.error ?? r.tail).trim().split('\n').pop()?.trim() ?? '';
  }

  /** Two short host commands at most once a minute, only when someone asks */
  async status(force = false): Promise<HostAutostartStatus> {
    if (!force && this.cached && Date.now() - this.cached.checkedAt < CACHE_MS) return this.cached;
    const inContainer = existsSync('/.dockerenv') || existsSync('/run/.containerenv');
    const hints: string[] = [];

    const dockerOut = await this.sh('systemctl is-enabled docker.service 2>&1 || true');
    const enabled = dockerOut === 'enabled' ? 'enabled' : /^(disabled|masked|static|indirect)$/.test(dockerOut) ? 'disabled' : 'unknown';
    if (enabled === 'disabled') hints.push('Docker 服务没有开机自启: 运行 scripts/install-autostart.sh 或 sudo systemctl enable docker');

    let restartPolicy: string | null = null;
    let containerDetail = '面板不在容器里运行, 开机自启要交给 systemd 之类的机制';
    if (inContainer) {
      const name = this.opts.containerName;
      const out = await this.sh(`docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' ${name} 2>&1 || true`);
      if (/^[a-z-]+$/.test(out)) {
        restartPolicy = out;
        containerDetail = `容器 ${name} 的 restart policy 是 ${out}`;
        if (!RESTARTING_POLICIES.has(out)) hints.push(`容器 restart policy 是 ${out}, 重启后不会自己回来: docker update --restart unless-stopped ${name}`);
      } else {
        containerDetail = `读不到容器 ${name} 的 restart policy: ${out || '无输出'}`;
      }
    }
    if (!this.opts.panelAutostart) hints.push('HX_WEBX_AUTOSTART=false, 面板起来后不会执行自启计划');

    if (!inContainer) hints.push('面板宿主直跑, 没有已知的开机拉起机制; 需要自己配 systemd 单元');
    const ready =
      inContainer && enabled === 'enabled' && this.opts.panelAutostart && restartPolicy !== null && RESTARTING_POLICIES.has(restartPolicy);
    this.cached = {
      inContainer,
      docker: { enabled, detail: dockerOut || '无输出' },
      container: { name: this.opts.containerName, restartPolicy, detail: containerDetail },
      panelAutostart: this.opts.panelAutostart,
      ready,
      hints,
      checkedAt: Date.now(),
    };
    return this.cached;
  }
}
