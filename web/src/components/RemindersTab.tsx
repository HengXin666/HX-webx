import { useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from '@hx/ui';
import type { Reminder, ReminderInput, ReminderList } from '../types';

/**
 * 「定时提醒」页 —— 定时提醒的配置面（用户 2026-10-05）。
 *
 * ## 需求原话与对应的实现判据
 *
 * | 用户说的 | 落在哪里 |
 * |---|---|
 * | 「间隔40分钟就提醒我需要喝水」 | `intervalMinutes`，新建时默认 40 |
 * | 「只能手动关闭的那种」 | `sticky=true` → 服务端发 critical + `-t 0` + `-w`；界面上明写"必须手动关" |
 * | 「能不能自己发出声音」 | `sound`，且**两路都走**（通知 hint + 独立播放器，见服务端 reminders.ts） |
 * | 「配置音效以及自定义的提醒的内容」 | 音效下拉（只列实测存在的）+ 标题/正文输入 |
 * | 「甚至是图标」 | `icon` 输入框，接受库存名或宿主文件路径 |
 * | 「比较二次元的风格」 | 见下方 `PRESETS` 与"预设当起点不当限制"的取舍 |
 *
 * ## 为什么「立即提醒」不 await
 *
 * 服务端那条路会**等到用户关掉通知**才返回（最长 24h）—— 那是刻意的语义。
 * 前端若 await，按钮会转圈转一整晚。所以这里 fire-and-forget，用 toast 说"已发出"。
 *
 * ## 为什么有预设（PRESETS）
 *
 * 用户说"想搞个二次元风格"，但让他自己从零填标题/正文/图标等于把创意成本丢回去。
 * 预设是**起点不是限制**：点一下填好四个字段，之后随便改。
 */

const PRESETS: Array<{ label: string; hint: string; icon: string; patch: Partial<ReminderInput> }> = [
  {
    label: '喝水',
    hint: '每 40 分钟',
    icon: 'icon-[solar--waterdrop-linear]',
    patch: {
      name: '喝水提醒',
      intervalMinutes: 40,
      title: '该喝水啦～',
      body: '主人，再不喝水皮肤会变差的哦！现在去接一杯吧～',
      sound: { kind: 'system', file: '/usr/share/sounds/freedesktop/stereo/complete.oga' },
    },
  },
  {
    label: '起来动动',
    hint: '每 60 分钟',
    icon: 'icon-[solar--running-2-linear]',
    patch: {
      name: '久坐提醒',
      intervalMinutes: 60,
      title: '站起来伸个懒腰嘛',
      body: '已经坐了一小时了哦。转转肩膀，看看远处，我等你回来～',
      sound: { kind: 'system', file: '/usr/share/sounds/freedesktop/stereo/message-new-instant.oga' },
    },
  },
  {
    label: '护眼',
    hint: '每 30 分钟',
    icon: 'icon-[solar--eye-linear]',
    patch: {
      name: '护眼提醒',
      intervalMinutes: 30,
      title: '让眼睛休息一下',
      body: '看向 6 米外的地方 20 秒。屏幕不会跑掉的啦。',
      sound: { kind: 'system', file: '/usr/share/sounds/freedesktop/stereo/bell.oga' },
    },
  },
  {
    label: '睡觉',
    hint: '每天该睡了',
    icon: 'icon-[solar--moon-sleep-linear]',
    patch: {
      name: '作息提醒',
      intervalMinutes: 90,
      title: '已经很晚了哦',
      body: '再不睡明天又要靠咖啡续命了…去洗漱好不好？',
      sound: { kind: 'system', file: '/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga' },
    },
  },
];

function fmtCountdown(ms: number): string {
  if (ms <= 0) return '即将提醒';
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m 后`;
  if (m > 0) return `${m}m ${s}s 后`;
  return `${s}s 后`;
}

/** 按图标名/标题挑一个 iconify 图标当卡面（没有真实图标文件时的兜底视觉） */
function iconClass(r: Reminder): string {
  const t = `${r.icon ?? ''} ${r.title}`;
  if (/水|drink|water/.test(t)) return 'icon-[solar--waterdrop-linear]';
  if (/眼|eye/.test(t)) return 'icon-[solar--eye-linear]';
  if (/睡|night/.test(t)) return 'icon-[solar--moon-sleep-linear]';
  if (/动|坐|stand/.test(t)) return 'icon-[solar--running-2-linear]';
  return 'icon-[solar--bell-ring-linear]';
}

export function RemindersTab({
  onToast,
}: {
  onToast: (text: string, kind?: 'success' | 'error') => void;
}) {
  const [data, setData] = useState<ReminderList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<Reminder | 'new' | null>(null);

  async function load() {
    try {
      const res = await fetch('/api/reminders');
      const body = (await res.json()) as { ok: boolean; data?: ReminderList; error?: string };
      if (!body.ok || !body.data) throw new Error(body.error ?? '读取提醒失败');
      setData(body.data);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  useEffect(() => {
    void load();
    // 30s 刷新一次倒计时。比服务端节拍(10s)稀 —— 这是给人看的数字, 不需要秒级精准。
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, []);

  const items = data?.items ?? [];
  const activeCount = useMemo(() => items.filter((i) => i.enabled).length, [items]);

  async function save(input: ReminderInput, id?: string) {
    const res = await fetch(id ? `/api/reminders/${id}` : '/api/reminders', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const body = (await res.json()) as { ok: boolean; error?: string };
    if (!body.ok) throw new Error(body.error ?? '保存失败');
    await load();
    onToast(id ? '提醒已更新' : '提醒已创建', 'success');
  }

  async function remove(id: string) {
    const res = await fetch(`/api/reminders/${id}`, { method: 'DELETE' });
    const body = (await res.json()) as { ok: boolean; error?: string };
    if (!body.ok) throw new Error(body.error ?? '删除失败');
    await load();
    onToast('提醒已删除', 'success');
  }

  async function toggle(r: Reminder) {
    const res = await fetch(`/api/reminders/${r.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !r.enabled }),
    });
    const body = (await res.json()) as { ok: boolean; error?: string };
    if (!body.ok) throw new Error(body.error ?? '切换失败');
    await load();
  }

  /**
   * 立即提醒一次。**故意不 await** —— 服务端要等到你关掉通知才返回,
   * await 会让按钮卡住（见文件头说明）。
   */
  function fireNow(r: Reminder) {
    onToast(`已发出「${r.name}」，去把它关掉吧～`, 'success');
    void fetch(`/api/reminders/${r.id}/trigger`, { method: 'POST' }).catch(() => undefined);
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="icon-[solar--bell-ring-linear] size-4 text-primary" />
            <h1 className="text-base font-semibold text-foreground">定时提醒</h1>
            {activeCount > 0 && <Badge variant="outline">{activeCount} 条在跑</Badge>}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {items.length === 0
              ? '还没有提醒。选一个预设，或者自己写一条。'
              : `共 ${items.length} 条 · 提醒会一直停在屏幕上，直到你亲手关掉它`}
          </p>
        </div>
        {/* 按钮紧贴标题文字块, 不用 ml-auto 推到右边缘 ——
            推到右边缘会让它看起来像"整屏的全局操作", 而它只属于提醒列表。 */}
        <Button variant="primary" size="sm" onClick={() => setEditing('new')}>
          ＋ 新建提醒
        </Button>
      </div>

      {err && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {err}
        </div>
      )}

      {items.length === 0 && (
        <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-dashed border-border/60 bg-primary/[0.03] p-4">
          <span className="text-xs text-muted-foreground">快速开始：</span>
          {PRESETS.map((p) => (
            <Button
              key={p.label}
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={() => setEditing({ ...p.patch, name: p.patch.name ?? p.label } as never)}
            >
              <span className={`${p.icon} size-4 text-muted-foreground`} />
              {p.label}
              <span className="text-[10px] text-muted-foreground">{p.hint}</span>
            </Button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3.5">
        {items.map((r) => (
          <Card key={r.id} className={r.enabled ? '' : 'opacity-55'}>
            <CardContent className="pt-4">
              <div className="mb-2.5 flex items-center gap-2.5">
                {r.icon?.includes('/') ? (
                  <span className="icon-[solar--gallery-linear] size-5 shrink-0 text-muted-foreground" />
                ) : (
                  <span className={`${iconClass(r)} size-5 shrink-0 text-primary`} />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-foreground">{r.name}</div>
                  <div className="text-[11px] text-muted-foreground">每 {r.intervalMinutes} 分钟</div>
                </div>
                {/* 「必须手动关闭」是这条提醒最该被看见的属性 —— 用 warning 变体,
                    不给它通用外观。 */}
                <Badge variant={r.sticky ? 'warning' : 'outline'}>
                  {r.sticky ? '手动关闭' : '自动消失'}
                </Badge>
              </div>

              <div className="mb-3">
                <div className="text-sm text-foreground">{r.title}</div>
                {r.body && (
                  <div className="mt-1 text-xs leading-relaxed text-muted-foreground">{r.body}</div>
                )}
              </div>

              <div className="flex flex-wrap gap-3 border-b border-border/40 pb-2.5 text-[11px] text-muted-foreground">
                <span>{r.enabled ? fmtCountdown(r.nextInMs) : '已暂停'}</span>
                <span title={r.sound.file}>
                  {r.sound.kind === 'none' ? '静音' : r.soundAvailable ? '音效就绪' : '音效文件缺失'}
                </span>
                <span>已提醒 {r.fireCount} 次</span>
              </div>

              <div className="flex flex-wrap gap-1.5 pt-2.5">
                <Button variant="primary" size="xs" onClick={() => fireNow(r)} title="立刻发一条（要你手动关掉它）">
                  立即提醒
                </Button>
                <Button variant="ghost" size="xs" onClick={() => void toggle(r)}>
                  {r.enabled ? '暂停' : '启用'}
                </Button>
                <Button variant="ghost" size="xs" onClick={() => setEditing(r)}>
                  编辑
                </Button>
                <Button
                  variant="destructive"
                  size="xs"
                  onClick={() => {
                    if (confirm(`删除提醒「${r.name}」？`)) {
                      void remove(r.id).catch((e) => onToast((e as Error).message, 'error'));
                    }
                  }}
                >
                  删除
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {editing && (
        <ReminderDialog
          initial={editing === 'new' ? null : editing}
          sounds={data?.sounds ?? []}
          onClose={() => setEditing(null)}
          onSave={async (input, id) => {
            await save(input, id);
            setEditing(null);
          }}
          onError={(m) => onToast(m, 'error')}
        />
      )}
    </div>
  );
}

/** 新建/编辑弹窗。预设点进来时 initial 是一份"半成品"，字段可随意改。 */
function ReminderDialog({
  initial,
  sounds,
  onClose,
  onSave,
  onError,
}: {
  initial: Reminder | null;
  sounds: Array<{ label: string; file: string }>;
  onClose: () => void;
  onSave: (input: ReminderInput, id?: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [interval, setInterval] = useState(String(initial?.intervalMinutes ?? 40));
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [icon, setIcon] = useState(initial?.icon ?? '');
  const [sticky, setSticky] = useState(initial?.sticky ?? true);
  const [soundFile, setSoundFile] = useState(initial?.sound?.file ?? sounds[0]?.file ?? '');
  const [noSound, setNoSound] = useState(initial?.sound?.kind === 'none');
  const [busy, setBusy] = useState(false);

  const NO_SOUND = '__none__';

  async function submit() {
    if (busy) return;
    if (!name.trim()) {
      onError('给提醒起个名字吧');
      return;
    }
    const mins = Number(interval);
    if (!Number.isFinite(mins) || mins < 1) {
      onError('间隔至少 1 分钟');
      return;
    }
    setBusy(true);
    try {
      await onSave(
        {
          name: name.trim(),
          intervalMinutes: mins,
          title: title.trim() || name.trim(),
          body: body.trim(),
          icon: icon.trim() || undefined,
          sticky,
          sound: noSound ? { kind: 'none' } : { kind: 'system', file: soundFile },
        },
        initial?.id,
      );
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{initial ? '编辑提醒' : '新建提醒'}</DialogTitle>
          <DialogDescription>提醒会一直停在屏幕上，直到你亲手关掉它。</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3.5 py-2">
          <label className="block">
            <span className="mb-1.5 block text-xs text-muted-foreground">名称（只给你自己在面板上看）</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="喝水提醒" autoFocus />
          </label>

          <div className="flex flex-wrap items-end gap-4">
            <label className="block w-[150px]">
              <span className="mb-1.5 block text-xs text-muted-foreground">每隔多少分钟</span>
              <Input
                type="number"
                min={1}
                value={interval}
                onChange={(e) => setInterval(e.target.value)}
                placeholder="40"
              />
            </label>
            <label className="flex cursor-pointer items-start gap-2 pb-1.5">
              <Switch checked={sticky} onCheckedChange={setSticky} />
              <span className="text-[13px] text-foreground">
                必须手动关闭
                <em className="block text-[11px] not-italic text-muted-foreground">
                  不点它就一直留在屏幕上（推荐）
                </em>
              </span>
            </label>
          </div>

          <label className="block">
            <span className="mb-1.5 block text-xs text-muted-foreground">通知标题（会显示在气泡上）</span>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="该喝水啦～" />
          </label>

          <label className="block">
            <span className="mb-1.5 block text-xs text-muted-foreground">通知正文</span>
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="主人，再不喝水皮肤会变差的哦！"
              rows={3}
            />
          </label>

          <label className="block">
            <span className="mb-1.5 block text-xs text-muted-foreground">
              图标（可留空；也可填宿主上的图片绝对路径，SVG/PNG 都行）
            </span>
            <Input value={icon} onChange={(e) => setIcon(e.target.value)} placeholder="dialog-information" />
          </label>

          <label className="block">
            <span className="mb-1.5 block text-xs text-muted-foreground">提醒音效</span>
            <Select
              value={noSound ? NO_SOUND : soundFile}
              onValueChange={(v) => {
                if (v === NO_SOUND) setNoSound(true);
                else {
                  setNoSound(false);
                  setSoundFile(v);
                }
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_SOUND}>不出声</SelectItem>
                {sounds.map((s) => (
                  <SelectItem key={s.file} value={s.file}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
