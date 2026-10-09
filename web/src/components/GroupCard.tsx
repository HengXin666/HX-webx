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
 *
 * ## 成员条项点一下 = 打开它「自己的」网页（用户 2026-10-09）
 *
 * 以前点成员名是「切到全部服务页并把搜索词设成它的名字」。用户要的是
 * 「每一条服务的项都应该能直接打开网页, 打开的是它们对应的网页, 而不是我们的代理网页」
 * —— 点这里期望的是**把那个服务打开**, 而不是**在面板里找到它**。
 *
 * 所以名字按钮改为打开 m.url（服务端下发的直连地址, 见 server/src/groupControl.ts）。
 * 「在列表里定位」没有被删掉, 而是缩成名字后面的一个定位图标: 它仍然有用
 * （要看这个服务的启停 / 日志 / 看护按钮时得去它的完整卡片）, 只是不再是默认动作。
 */
export function GroupCard({
  group,
  busy,
  onStartAll,
  onStopAll,
  onEdit,
  onDelete,
  onOpenService,
  onLocateService,
}: {
  group: ServiceGroupView;
  busy: boolean;
  onStartAll: () => void;
  onStopAll: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /** 打开该成员自己的网页（直连地址） */
  onOpenService: (url: string) => void;
  /** 在「全部服务」列表里定位该成员（次要动作） */
  onLocateService: (name: string) => void;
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
            {/* 名字 = 真链接: 中键新标签 / 右键复制地址这些浏览器既有能力都保留。
                m.url 是服务端下发的直连地址; 没有地址（成员已注销）时退化成纯文本,
                而不是渲染一个点了没反应的按钮。 */}
            {m.url ? (
              <a
                className="gm-name"
                href={m.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  onOpenService(m.url as string);
                }}
                title={`打开 ${m.name} 自己的网页 ${m.url}`}
              >
                {m.name}
              </a>
            ) : (
              <span className="gm-name gm-name-dead" title={m.reason ?? '该成员没有可用地址'}>
                {m.name}
              </span>
            )}
            {m.port !== undefined && <span className="gm-port">:{m.port}</span>}
            {/* 次要动作: 去这张卡片的完整形态看启停 / 日志 / 看护 */}
            <button
              className="gm-locate"
              onClick={() => onLocateService(m.name)}
              title="在「全部服务」里定位它（看启停 / 日志 / 看护）"
              aria-label={`在全部服务里定位 ${m.name}`}
            >
              <span className="icon-[solar--eye-linear] size-3" aria-hidden />
            </button>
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
