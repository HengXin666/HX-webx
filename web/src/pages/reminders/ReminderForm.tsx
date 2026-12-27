import { useState } from 'react';
import { Button } from '@hx/ui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hx/ui/ui/dialog';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { Switch } from '@hx/ui/ui/switch';
import { Textarea } from '@hx/ui/ui/textarea';
import { StatefulButton } from '@hx/ui/interactions';
import { saveReminder } from '../../data/actions';
import type { ReminderDeliver, ReminderInput } from '../../types';

const NO_SOUND = '__none__';

export function ReminderForm({
  id,
  initial,
  sounds,
  onClose,
}: {
  id?: string;
  initial: ReminderInput | null;
  sounds: Array<{ label: string; file: string }>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [interval, setIntervalText] = useState(String(initial?.intervalMinutes ?? 40));
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [icon, setIcon] = useState(initial?.icon ?? '');
  const [sticky, setSticky] = useState(initial?.sticky ?? true);
  const [deliver, setDeliver] = useState<ReminderDeliver>(initial?.deliver ?? 'webx');
  const [sound, setSound] = useState(initial?.sound?.kind === 'none' ? NO_SOUND : (initial?.sound?.file ?? sounds[0]?.file ?? NO_SOUND));
  const [error, setError] = useState<string | null>(null);
  const mins = Number(interval);

  const submit = async () => {
    const bad = !name.trim() ? '给提醒起个名字吧' : !Number.isFinite(mins) || mins < 1 ? '间隔至少 1 分钟' : null;
    setError(bad);
    if (bad) throw new Error(bad);
    await saveReminder(
      {
        name: name.trim(),
        intervalMinutes: mins,
        title: title.trim() || name.trim(),
        body: body.trim(),
        icon: icon.trim() || undefined,
        sticky,
        deliver,
        sound: sound === NO_SOUND ? { kind: 'none' } : { kind: 'system', file: sound },
      },
      id,
    );
    onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{id ? '编辑提醒' : '新建提醒'}</DialogTitle>
          <DialogDescription>按间隔弹桌面通知; 「必须手动关闭」的提醒会一直停在屏幕上</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <Field label="名称" required description="只给你自己在面板上看">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="喝水提醒" autoFocus />
          </Field>
          <div className="grid grid-cols-2 items-end gap-3">
            <Field label="每隔多少分钟" required>
              <Input type="number" min={1} value={interval} onChange={(e) => setIntervalText(e.target.value)} />
            </Field>
            <Field label="必须手动关闭" orientation="horizontal" description="不点它就一直留在屏幕上">
              <Switch checked={sticky} onCheckedChange={setSticky} />
            </Field>
          </div>
          <Field label="提醒方式" description="灵动岛: 由 HX-Island 出卡片和声音, 这里不再弹系统通知">
            <Select value={deliver} onValueChange={(v) => setDeliver(v as ReminderDeliver)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="webx">系统通知</SelectItem>
                <SelectItem value="island">灵动岛</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="通知标题">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="该喝水啦～" />
          </Field>
          <Field label="通知正文">
            <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} />
          </Field>
          <Field label="图标" description="库存图标名, 或宿主上的图片绝对路径 (SVG/PNG)">
            <Input value={icon} onChange={(e) => setIcon(e.target.value)} placeholder="dialog-information" />
          </Field>
          <Field label="提醒音效">
            <Select value={sound} onValueChange={setSound}>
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
          </Field>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <StatefulButton action={submit} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
            保存
          </StatefulButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
