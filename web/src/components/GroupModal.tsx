import { useState } from 'react';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Switch,
  cn,
} from '@hx/ui';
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
 *
 * 视觉层 2026-10-05 迁到 HX-UI：手写遮罩换成 `Dialog`（受控 `open` / 关闭时调 `onClose`），
 * 输入走 `Input`、自启开关走 `Switch`（原来是裸 `<input type="checkbox">`），
 * 上下移/移出走 `Button` + iconify 图标。原来的 `group-pick-*` / `pick-*` 自定义 class
 * 全部删除，成员行的"已失效"标记改由 `Badge` 表达。三件事的**交互与判据一律未改**。
 */

/** 字段标签（原来是 `.field-label`） */
const LABEL_ROW = 'mb-1.5 flex items-center gap-2 text-xs font-medium text-muted-foreground';
/** 字段提示（原来是 `.field-hint`） */
const HINT = 'mt-1 block text-[11px] leading-relaxed text-muted-foreground/75';
const ERROR =
  'rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive';
/** 两栏点选面板的列表容器（原来是 `.group-pick-list`） */
const PICK_LIST =
  'flex max-h-[260px] flex-col gap-1 overflow-y-auto rounded-lg border border-border bg-muted/20 p-1.5';
/** 可点击的服务行（原来是 `.pick-item`） */
const PICK_ITEM =
  'flex w-full items-center gap-2 rounded-md border border-border bg-card px-2 py-1.5 text-left text-[12px] text-foreground transition-colors hover:border-primary/50';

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
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[88vh] max-w-[min(780px,calc(100%_-_2rem))] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{group ? `编辑服务组 · ${group.name}` : '新建服务组'}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-3.5 py-1">
          <div className="flex flex-wrap items-start gap-3">
            <label className="block min-w-[180px] flex-1">
              <span className={LABEL_ROW}>组名 *</span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如: jungle"
                spellCheck={false}
                disabled={Boolean(group)}
              />
              <span className={HINT}>
                {group ? '组名是标识，不可改（要换名请新建后删旧的）' : '唯一标识，用于 /api/groups/<组名>'}
              </span>
            </label>
            <label className="block min-w-[180px] flex-1">
              <span className={LABEL_ROW}>展示标题（可选）</span>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如: Jungle 控制台" />
            </label>
          </div>

          <label className="block">
            <span className={LABEL_ROW}>说明（可选）</span>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="这一组是干什么的…" />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1.5 text-[11.5px] text-muted-foreground">已注册服务（点击加入）</div>
              <div className={PICK_LIST}>
                {available.length === 0 && (
                  <div className="px-2.5 py-2.5 text-center text-[12px] text-muted-foreground">
                    没有可加入的服务
                  </div>
                )}
                {available.map((s) => (
                  <button key={s.name} className={PICK_ITEM} onClick={() => toggle(s.name)}>
                    <span className="min-w-0 flex-1 truncate font-mono">{s.name}</span>
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">:{s.port}</span>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[11.5px] text-muted-foreground">组内成员（顺序 = 启动顺序）</div>
              <div className={PICK_LIST}>
                {members.length === 0 && (
                  <div className="px-2.5 py-2.5 text-center text-[12px] text-muted-foreground">
                    还没有成员
                  </div>
                )}
                {members.map((m, i) => {
                  const live = registered.has(m);
                  return (
                    <div
                      key={m}
                      className={cn(
                        PICK_ITEM,
                        'bg-muted/40',
                        // 已注销成员：虚线边框 + 降透明度（原来是 `.pick-item-missing`），保留而不静默丢弃
                        !live && 'border-dashed opacity-70',
                      )}
                    >
                      <span className="grid size-[18px] shrink-0 place-items-center rounded bg-accent/60 text-[10.5px] font-bold text-foreground">
                        {i + 1}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate font-mono"
                        title={live ? m : '该服务已注销，注册回来即可恢复'}
                      >
                        {m}
                        {!live && (
                          <Badge variant="warning" className="ml-1.5 align-middle">
                            已失效
                          </Badge>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => move(i, -1)}
                          title="上移（更早启动）"
                          aria-label="上移"
                        >
                          <span className="icon-[solar--alt-arrow-up-linear]" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => move(i, 1)}
                          title="下移（更晚启动）"
                          aria-label="下移"
                        >
                          <span className="icon-[solar--alt-arrow-down-linear]" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => toggle(m)}
                          title="移出组"
                          aria-label="移出组"
                        >
                          <span className="icon-[solar--close-circle-linear]" />
                        </Button>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <Switch
              className="mt-0.5"
              checked={autostart}
              onCheckedChange={setAutostart}
              aria-label="开机自启动这一组"
            />
            <div className="min-w-0">
              {/* 标签就是原来的 `<label>` 包裹文案：这里改成可点文本，
                  点击等价于切换开关 —— 与原来"点整行的文字也能勾上"一致 */}
              <span
                className="mb-1.5 block text-xs font-medium text-foreground"
                onClick={() => setAutostart(!autostart)}
              >
                开机自启动这一组
              </span>
              <span className={HINT}>
                服务端被系统拉起来后，按上面的顺序把这组服务一并拉起（已经在跑的会跳过）。
                真正"开机"由 Docker/compose 的 restart policy 保证，见面板右上「自启」说明。
              </span>
            </div>
          </div>

          {error && <div className={ERROR}>{error}</div>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? '保存中…' : group ? '保存修改' : '创建服务组'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
