import { useState } from 'react';
import type { GroupRequest, ServiceGroupView, ServiceView } from '../types';

/**
 * 服务组编辑弹窗 —— "哪几个服务算一组、要不要开机自启"。
 *
 * 三件事刻意做成现在这样（都被否决过别的做法，见
 * .agents/notes/implemented/feature/2026-09-15-service-groups-and-autostart.md）：
 *
 * 1. **成员顺序就是启动顺序**，所以选择顺序有意义：点一下加入，再点一下（或在已选列表里
 *    点上移/下移）调整。不给拖拽 —— 面板的其它交互一个拖拽都没有，为两个成员引入
 *    一套拖拽排序不划算，上下箭头反而更精确。
 * 2. **写入时严格**：服务端会拒绝不存在的成员，这里也直接把已注册服务列出来点选，
 *    不让用户手打名字打错。
 * 3. **已选成员保留但标灰**：组里可能有已被注销的成员（服务端读取时宽容），
 *    编辑时如实显示"已失效"而不是悄悄丢掉 —— 丢掉等于替用户删配置。
 */
export function GroupModal({
  open,
  group,
  services,
  onClose,
  onSubmit,
}: {
  open: boolean;
  /** 编辑已有组时传入；新建时为 null */
  group: ServiceGroupView | null;
  services: ServiceView[];
  onClose: () => void;
  onSubmit: (req: GroupRequest) => Promise<void>;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [title, setTitle] = useState(group?.title ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [members, setMembers] = useState<string[]>(group?.members ?? []);
  const [autostart, setAutostart] = useState(group?.autostart ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 组件用 key 重新挂载来重置表单，所以这里不需要 useEffect 同步 props */

  if (!open) return null;

  const registered = new Set(services.map((s) => s.name));
  const available = services.filter((s) => !members.includes(s.name));

  const toggle = (n: string) => {
    setMembers((prev) => (prev.includes(n) ? prev.filter((m) => m !== n) : [...prev, n]));
  };

  const move = (idx: number, delta: number) => {
    setMembers((prev) => {
      const next = [...prev];
      const to = idx + delta;
      if (to < 0 || to >= next.length) return prev;
      const a = next[idx]!;
      const b = next[to]!;
      next[idx] = b;
      next[to] = a;
      return next;
    });
  };

  const submit = async () => {
    const n = name.trim();
    if (!n) {
      setError('请填写组名');
      return;
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(n)) {
      setError('组名仅支持字母/数字/中划线/点，且不能以符号开头');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        name: n,
        title: title.trim() || undefined,
        description: description.trim() || undefined,
        members,
        autostart,
        source: 'manual',
      });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal group-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{group ? `编辑服务组 · ${group.name}` : '新建服务组'}</h2>
          <button className="btn btn-ghost" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="modal-body">
          <div className="field-row">
            <label className="field">
              <span className="field-label">组名 *</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如: jungle"
                spellCheck={false}
                disabled={Boolean(group)}
              />
              <span className="field-hint">{group ? '组名是标识，不可改（要换名请新建后删旧的）' : '唯一标识，用于 /api/groups/<组名>'}</span>
            </label>
            <label className="field">
              <span className="field-label">展示标题（可选）</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如: Jungle 控制台" />
            </label>
          </div>

          <label className="field">
            <span className="field-label">说明（可选）</span>
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="这一组是干什么的…" />
          </label>

          <div className="group-pick">
            <div className="group-pick-col">
              <div className="group-pick-title">已注册服务（点击加入）</div>
              <div className="group-pick-list">
                {available.length === 0 && <div className="group-pick-empty">没有可加入的服务</div>}
                {available.map((s) => (
                  <button key={s.name} className="pick-item" onClick={() => toggle(s.name)}>
                    <span className="pick-name">{s.name}</span>
                    <span className="pick-port">:{s.port}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="group-pick-col">
              <div className="group-pick-title">组内成员（顺序 = 启动顺序）</div>
              <div className="group-pick-list">
                {members.length === 0 && <div className="group-pick-empty">还没有成员</div>}
                {members.map((m, i) => (
                  <div key={m} className={`pick-item pick-item-selected ${registered.has(m) ? '' : 'pick-item-missing'}`}>
                    <span className="pick-order">{i + 1}</span>
                    <span className="pick-name" title={registered.has(m) ? m : '该服务已注销，注册回来即可恢复'}>
                      {m}
                      {!registered.has(m) && <span className="pick-missing-tag">已失效</span>}
                    </span>
                    <span className="pick-actions">
                      <button className="btn btn-xs btn-ghost" onClick={() => move(i, -1)} title="上移（更早启动）">↑</button>
                      <button className="btn btn-xs btn-ghost" onClick={() => move(i, 1)} title="下移（更晚启动）">↓</button>
                      <button className="btn btn-xs btn-ghost" onClick={() => toggle(m)} title="移出组">✕</button>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <label className="field field-check">
            <input type="checkbox" checked={autostart} onChange={(e) => setAutostart(e.target.checked)} />
            <span>
              <span className="field-label">开机自启动这一组</span>
              <span className="field-hint">
                服务端被系统拉起来后，按上面的顺序把这组服务一并拉起（已经在跑的会跳过）。
                真正"开机"由 Docker/compose 的 restart policy 保证，见面板右上「自启」说明。
              </span>
            </span>
          </label>

          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? '保存中…' : group ? '保存修改' : '创建服务组'}
          </button>
        </div>
      </div>
    </div>
  );
}
