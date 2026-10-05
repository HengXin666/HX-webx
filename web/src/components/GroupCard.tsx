import { useState } from 'react';
import type { GroupMemberView, ServiceGroupView } from '../types';

/**
 * 服务组卡片 —— 一眼看清"这一组是干嘛的、跑没跑"，一键整组启停。
 *
 * 为什么要有这张卡（而不是只在单个服务卡片上加个标签）：
 * 用户真正的工作单位是**项目**，不是单个进程。前端和后端的"跑没跑"必须一起看，
 * 否则每换一个项目都要在几十张卡片里认名字。组卡就是那个"项目视角"。
 *
 * 三个刻意的取舍：
 * - **顺序可见**：成员按组内顺序列出并带序号，因为那正是停止时的反序 ——
 *   前端先停、后端后停这件事必须能一眼看出来，而不是藏在实现里。
 * - **失败不隐藏**：failed 状态的成员直接标出来，整组的"健康"判定也因此变 false
 *   （见 serviceControl.buildGroupView）。
 * - **跳过要说人话**：成员是用户自己在终端起的（非面板托管）时，组停止会把它
 *   记成"跳过"而不是失败 —— 面板不该假装自己停了别人的进程。
 */
export function GroupCard({
  group,
  busy,
  onStartAll,
  onStopAll,
  onEdit,
  onDelete,
  onOpenService,
}: {
  group: ServiceGroupView;
  busy: boolean;
  onStartAll: () => void;
  onStopAll: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onOpenService: (name: string) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  const stateCls = group.healthy ? 'ok' : group.runningCount > 0 ? 'partial' : 'idle';
  const stateText = group.empty
    ? '空组'
    : group.healthy
      ? '运行中 ' + group.runningCount + '/' + group.total
      : group.runningCount > 0
        ? '部分运行 ' + group.runningCount + '/' + group.total
        : '未运行';

  const memberState = (m: GroupMemberView): string => {
    if (m.missing) return '已注销';
    if (m.runState === 'running') return '运行中';
    if (m.runState === 'failed') return '启动失败';
    if (m.online) return '在线(非托管)';
    return '未运行';
  };

  const memberCls = (m: GroupMemberView): string => {
    if (m.missing) return 'gm-missing';
    if (m.runState === 'running') return 'gm-running';
    return m.online ? 'gm-online' : 'gm-offline';
  };

  return (
    <article className={'group-card group-' + stateCls}>
      <div className="group-head">
        <div className="group-title-row">
          <h3 className="group-title" title={group.name}>
            {group.title || group.name}
          </h3>
          <span className="badge badge-group">{group.name}</span>
          <span className={'badge group-badge-' + stateCls}>{stateText}</span>
          {group.autostart && (
            <span
              className="badge badge-autostart"
              title="服务端(容器)被拉起时会把这一组服务一并带起来"
            >
              开机自启
            </span>
          )}
        </div>
        <span className="group-stat" title="在线成员 / 已注册成员">
          {group.onlineCount}/{group.total} 在线
        </span>
      </div>

      {group.description && <p className="group-desc">{group.description}</p>}

      <ul className="group-members">
        {group.members.length === 0 && (
          <li className="group-member-empty">这个组还没有成员，点「编辑」加入服务</li>
        )}
        {group.membersView.map((m, i) => (
          <li
            key={m.name}
            className={'group-member ' + memberCls(m)}
            title={m.reason ?? ''}
          >
            <span className="gm-order">{i + 1}</span>
            <span className={m.online ? 'dot dot-online' : 'dot dot-offline'} />
            <button
              className="gm-name"
              onClick={() => onOpenService(m.name)}
              title="在下方服务列表里定位它"
            >
              {m.name}
            </button>
            {m.port !== undefined && <span className="gm-port">:{m.port}</span>}
            <span className="gm-state">{memberState(m)}</span>
          </li>
        ))}
      </ul>

      {confirmDelete ? (
        <div className="group-foot confirm-row">
          <span className="confirm-hint">删除这个组？（只删编排，不动任何进程）</span>
          <button className="btn btn-sm btn-danger" onClick={onDelete}>
            确认删除
          </button>
          <button className="btn btn-sm btn-ghost" onClick={() => setConfirmDelete(false)}>取消</button>
        </div>
      ) : (
        <div className="group-foot">
          <div className="group-foot-run">
            <button
              className="btn btn-sm btn-primary"
              disabled={busy || !group.canStartAll}
              title={
                group.canStartAll
                  ? '按成员顺序逐个启动，每个都等端口就绪后再起下一个'
                  : '组内没有可启动的成员（没配启动命令 / 都已在运行）'
              }
              onClick={onStartAll}
            >
              {busy ? '处理中…' : '▶ 一键启动'}
            </button>
            <button
              className="btn btn-sm btn-outline"
              disabled={busy || !group.canStopAll}
              title={
                group.canStopAll
                  ? '按启动顺序反序停止（先停前端，再停后端）'
                  : '组内没有可由面板停止的成员（都不是面板启动的）'
              }
              onClick={onStopAll}
            >
              ■ 一键关闭
            </button>
          </div>
          <div className="group-foot-manage">
            <button className="btn btn-sm btn-ghost" onClick={onEdit}>编辑</button>
            <button className="btn btn-sm btn-ghost" onClick={() => setConfirmDelete(true)}>
              删除
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
