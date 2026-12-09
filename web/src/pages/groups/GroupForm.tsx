// Create / edit a group. Autostart is not edited here: its one switch lives on the autostart page, and saving keeps the current value
import { useState } from 'react';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hx/ui/ui/dialog';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemMeta, ItemTitle } from '@hx/ui/ui/item';
import { ScrollArea } from '@hx/ui/ui/scroll-area';
import { StatefulButton } from '@hx/ui/interactions';
import { ArrowDown, ArrowUp, Plus, Search, X } from 'lucide-react';
import { saveGroup } from '../../data/actions';
import type { ServiceGroupView, ServiceView } from '../../types';

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function GroupForm({
  group,
  services,
  onClose,
}: {
  group: ServiceGroupView | null;
  services: ServiceView[];
  onClose: (saved?: string) => void;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [title, setTitle] = useState(group?.title ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [members, setMembers] = useState<string[]>(group?.members ?? []);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);

  const registered = new Set(services.map((s) => s.name));
  const f = filter.trim().toLowerCase();
  const available = services.filter((s) => !members.includes(s.name) && (!f || s.name.toLowerCase().includes(f) || String(s.port).includes(f)));

  const move = (i: number, d: number) =>
    setMembers((prev) => {
      const to = i + d;
      if (to < 0 || to >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[to]] = [next[to]!, next[i]!];
      return next;
    });

  const submit = async () => {
    const n = name.trim();
    const bad = !n ? '请填写组名' : !NAME_RE.test(n) ? '组名仅支持字母/数字/中划线/点, 且不能以符号开头' : null;
    if (bad) {
      setError(bad);
      throw new Error(bad);
    }
    setError(null);
    try {
      await saveGroup({
        name: n,
        title: title.trim() || undefined,
        description: description.trim() || undefined,
        order: group?.order,
        members,
        autostart: group?.autostart ?? false,
        source: 'manual',
      });
      onClose(n);
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{group ? `编辑服务组 · ${group.name}` : '新建服务组'}</DialogTitle>
          <DialogDescription>把要一起起停的服务编成一组; 成员顺序就是启动顺序, 停止时反序</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="组名" required description={group ? '组名是标识, 不可改' : '唯一标识, 用于 /api/groups/<组名>'}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="jungle" spellCheck={false} disabled={Boolean(group)} />
          </Field>
          <Field label="展示标题">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Jungle 控制台" />
          </Field>
        </div>
        <Field label="说明">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="这一组是干什么的" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="text-sm font-medium">已注册服务</div>
            <Input size="sm" leading={<Search />} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="筛选" />
            <ScrollArea className="h-64 rounded-lg border">
              <ItemGroup size="sm" className="p-1">
                {available.length === 0 && <p className="p-3 text-center text-sm text-muted-foreground">没有可加入的服务</p>}
                {available.map((s) => (
                  <Item key={s.name} asChild>
                    <button type="button" onClick={() => setMembers((m) => [...m, s.name])}>
                      <ItemMedia>
                        <Plus className="size-3.5 text-muted-foreground" />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle className="font-mono font-normal">{s.name}</ItemTitle>
                      </ItemContent>
                      <ItemMeta className="font-mono">:{s.port}</ItemMeta>
                    </button>
                  </Item>
                ))}
              </ItemGroup>
            </ScrollArea>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="text-sm font-medium">组内成员 (顺序 = 启动顺序)</div>
            <ScrollArea className="h-[18.5rem] rounded-lg border">
              <ItemGroup size="sm" className="p-1">
                {members.length === 0 && <p className="p-3 text-center text-sm text-muted-foreground">从左边点选加入</p>}
                {members.map((m, i) => (
                  <Item key={m} variant="muted" className="mb-1">
                    <ItemMedia>
                      <Badge variant="secondary" className="size-5 justify-center p-0 tabular-nums">
                        {i + 1}
                      </Badge>
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle className="font-mono font-normal">
                        {m}
                        {!registered.has(m) && (
                          <Badge variant="outline" dot="warning" className="ml-1.5">
                            已失效
                          </Badge>
                        )}
                      </ItemTitle>
                    </ItemContent>
                    <ItemActions reveal="always">
                      <Button type="button" size="icon-xs" variant="ghost" aria-label="上移" onClick={() => move(i, -1)} disabled={i === 0}>
                        <ArrowUp />
                      </Button>
                      <Button type="button" size="icon-xs" variant="ghost" aria-label="下移" onClick={() => move(i, 1)} disabled={i === members.length - 1}>
                        <ArrowDown />
                      </Button>
                      <Button type="button" size="icon-xs" variant="ghost" aria-label="移出组" onClick={() => setMembers((xs) => xs.filter((x) => x !== m))}>
                        <X />
                      </Button>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            </ScrollArea>
          </div>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onClose()}>
            取消
          </Button>
          <StatefulButton action={submit} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
            {group ? '保存修改' : '创建服务组'}
          </StatefulButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
