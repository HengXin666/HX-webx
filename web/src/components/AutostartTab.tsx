import type { AutostartStatus, ServiceGroupView } from '../types';

/**
 * 自启动页 —— 一个独立的 Tab，专门用来**配置哪些服务组开机自启**。
 *
 * 为什么从「状态面板」改成「管理页」（用户 2026-09-15 要求「分不同的 tab，
 * 让我可以配置哪些服务组开启自启动」）：
 * 上一版把自启做成了 toolbar 上的一个折叠面板，里面只有只读状态 + 一个「现在跑一轮」按钮。
 * 想开自启还得回到组卡片的「编辑」弹窗里勾 —— 也就是说「自启」这件事被拆在了两个地方：
 * 状态在这里看，配置在那边改。这一版把它收进一个 Tab：**状态 + 配置在同一屏**。
 *
 * 两件事在页面上刻意分开呈现（它们真的是两回事，见决策记录）：
 * ① 界面这里配的：**哪些服务组被本面板编排**（写 groups.json）；
 * ② 界面配不了的：**Docker 会不会在开机时把本面板拉起来**（compose restart policy），
 *    只能显示探测结果 + 排查命令，不能假装它已经被界面管住了。
 */
export function AutostartTab({
  status,
  groups,
  busyGroup,
  running,
  onToggle,
  onRun,
}: {
  status: AutostartStatus | null;
  /** 全部服务组（顺序已按 order 排好，直接渲染即可） */
  groups: ServiceGroupView[];
  /** 正在保存自启开关的组名 */
  busyGroup: string | null;
  /** 正在跑手动编排 */
  running: boolean;
  onToggle: (group: ServiceGroupView, next: boolean) => void;
  onRun: () => void;
}) {
  const modeText: Record<string, string> = {
    'container-restart-policy': '容器 restart policy（Docker 开机自启时拉起面板）',
    none: '未探测到自启机制（面板在宿主直跑，需自行交给 systemd 等）',
  };

  const autoGroups = groups.filter((g) => g.autostart);
  const last = status?.last ?? null;
  const started = last ? last.items.reduce((n, g) => n + g.items.filter((i) => i.action === 'started').length, 0) : 0;

  return (
    <div className="autostart-tab">
      <section className="panel autostart-panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">自启动</h2>
            <p className="panel-sub">
              面板被系统拉起后，会把下面勾选的每组服务按顺序一并带起来。
              已经在跑的成员会被跳过，不会重复拉起。
            </p>
          </div>
          <button className="btn btn-sm btn-outline" onClick={onRun} disabled={running}>
            {running ? '编排中…' : '现在跑一轮编排'}
          </button>
        </div>

        <div className="autostart-grid">
          <div className="autostart-item">
            <div className="autostart-label">面板自身怎么被拉起来</div>
            <div className="autostart-value">
              {modeText[status?.mode ?? 'none'] ?? status?.mode ?? '—'}
            </div>
            <div className="autostart-hint">
              {status?.detail ?? '（未取到，服务端可能太旧）'}
              <br />
              这一层由 Docker/compose 决定，<strong>不是</strong>下面能改的开关；
              它没配好，下面勾了也不会发生。
            </div>
            <code className="autostart-cmd">
              {'docker inspect -f \'{{.HostConfig.RestartPolicy.Name}}\' hx-webx'}
            </code>
          </div>
          <div className="autostart-item">
            <div className="autostart-label">编排开关（服务端实例）</div>
            <div className="autostart-value">
              {status?.enabled ? '已启用' : '已关闭（HX_WEBX_AUTOSTART=false）'}
            </div>
            <div className="autostart-hint">
              这里关掉 = 整个实例都不再编排；某一组要不要自启，用右边的开关单独设。
              改这个开关需要改环境变量并重启容器。
            </div>
          </div>
        </div>
      </section>

      <section className="panel autostart-panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">开机自启的服务组</h2>
            <p className="panel-sub">
              打开开关立即生效并落盘（下次面板启动就按这个清单拉服务）；
              关掉只是不再自动拉，不会去停已经在跑的服务。
            </p>
          </div>
          <span className="autostart-count">{autoGroups.length} / {groups.length} 组已开启</span>
        </div>

        {groups.length === 0 ? (
          <div className="autostart-empty">
            还没有服务组。先去「分组视图」把要一起起停的服务编成一组，再回来开自启。
          </div>
        ) : (
          <ul className="autostart-toggle-list">
            {groups.map((g) => (
              <li key={g.name} className={g.autostart ? 'as-row as-row-on' : 'as-row'}>
                <label className="as-switch" title={g.autostart ? '点击关闭自启' : '点击开启自启'}>
                  <input
                    type="checkbox"
                    checked={g.autostart}
                    disabled={busyGroup === g.name}
                    onChange={(e) => onToggle(g, e.target.checked)}
                  />
                  <span className="as-slider" />
                </label>
                <div className="as-main">
                  <div className="as-title-row">
                    <span className="as-title">{g.title || g.name}</span>
                    <span className="badge badge-group">{g.name}</span>
                    {g.empty
                      ? <span className="badge group-badge-idle">空组</span>
                      : <span className="as-stat">{g.onlineCount}/{g.total} 在线</span>}
                  </div>
                  <div className="as-members" title="按此顺序启动">
                    {g.members.length === 0 ? '（没有成员）' : g.members.join(' → ')}
                  </div>
                </div>
                <span className={g.autostart ? 'as-state as-state-on' : 'as-state'}>
                  {busyGroup === g.name ? '保存中…' : g.autostart ? '开机自启' : '不自动'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel autostart-panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">上次编排</h2>
            <p className="panel-sub">
              面板每次启动都会跑一轮，结果落盘；这里显示最近一次。
            </p>
          </div>
        </div>
        {!last ? (
          <div className="autostart-hint">本进程启动以来还没有跑过编排。</div>
        ) : (
          <>
            <div className="autostart-hint">
              {new Date(last.at).toLocaleString('zh-CN', { hour12: false })}
              {' · '}
              {last.trigger === 'boot' ? '面板启动时' : '手动触发'}
              {last.note ? ' · ' + last.note : ''}
              {last.deferred ? '（宽限期内延后，不算一次编排）' : ''}
            </div>
            {last.items.map((g) => (
              <div key={g.name} className="autostart-result">
                <div className="autostart-result-head">{g.summary}</div>
                {g.items.map((i) => (
                  <div key={i.name} className={'autostart-result-item ar-' + i.action}>
                    <span className="ar-name">{i.name}</span>
                    <span className="ar-msg">{i.message}</span>
                  </div>
                ))}
              </div>
            ))}
            {started === 0 && last.items.length === 0 && (
              <div className="autostart-hint">这一轮没有任何组需要拉起（都已在跑或没配启动命令）。</div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
