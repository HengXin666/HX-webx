// Address book: every listening or registered port mapped to a name. Filters are ?q (name or port) and ?show; ?register=<port> opens
// the "登记为外部服务" dialog so it survives refresh and back
import { useMemo, useState } from 'react';
import { DataTable, type ColumnDef } from '@hx/ui/data';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Chip, ChipGroup } from '@hx/ui/ui/chip-group';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hx/ui/ui/dialog';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Progress } from '@hx/ui/ui/progress';
import { StatefulButton } from '@hx/ui/interactions';
import { BookmarkPlus, Search } from 'lucide-react';
import { registerExternal } from '../../data/actions';
import { useResource } from '../../data/store';
import { href, serviceHref } from '../../route';
import { Link, navigate, useQuery } from '../../router';
import type { PortRow, PortsView } from '../../types';
import { EmptyState, Hint, Loading, PageHeader, Section } from '../../ui/kit';

type Show = 'registered' | 'external' | 'alienate';

// Framework defaults always count; any other low port only when a service of ours sits on it
export const shouldAlienate = (r: PortRow) => r.isDefault || (r.service !== null && r.port < 10000);

function matches(r: PortRow, q: string): boolean {
  if (!q) return true;
  return String(r.port).includes(q) || (r.service ?? '').includes(q) || (r.project ?? '').toLowerCase().includes(q) || (r.process ?? '').toLowerCase().includes(q);
}

function RegisterDialog({ port, onClose }: { port: number; onClose: () => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name.trim())) {
      setError('名字仅支持字母/数字/中划线/点, 且不能以符号开头');
      throw new Error('invalid name');
    }
    const s = await registerExternal(name.trim(), port);
    navigate(serviceHref(s.name));
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>登记端口 {port}</DialogTitle>
          <DialogDescription>给它起个名字: 之后用名字找它, 面板代理和看在线状态, 但不会启动或停止它</DialogDescription>
        </DialogHeader>
        <Field label="名字" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-tool" autoFocus spellCheck={false} />
        </Field>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <StatefulButton action={save} pendingLabel="登记中" successLabel="已登记" errorLabel="未登记">
            登记
          </StatefulButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AddressBookPage() {
  const [query, setQuery] = useQuery();
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const show = (query.get('show') ?? '') as Show | '';
  const registering = Number(query.get('register'));
  const res = useResource<PortsView>('ports', 10_000);
  const data = res.data;

  const all = data?.rows ?? [];
  const counts = useMemo(
    () => ({
      registered: all.filter((r) => r.service).length,
      external: all.filter((r) => !r.service).length,
      alienate: all.filter(shouldAlienate).length,
    }),
    [all],
  );
  const rows = useMemo(
    () =>
      all
        .filter((r) => matches(r, q))
        .filter((r) => (show === 'registered' ? r.service : show === 'external' ? !r.service : show === 'alienate' ? shouldAlienate(r) : true)),
    [all, q, show],
  );

  const columns = useMemo<ColumnDef<PortRow>[]>(
    () => [
      {
        id: 'name',
        header: '名字',
        enableSorting: false,
        cell: ({ row: { original: r } }) =>
          r.service ? (
            <Link to={serviceHref(r.service)} className="font-mono font-medium hover:text-brand hover:underline">
              {r.service}
            </Link>
          ) : (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Badge variant="outline">外部</Badge>
              <span className="truncate font-mono text-xs">{r.process ?? '未知进程'}</span>
            </span>
          ),
      },
      {
        id: 'port',
        header: '端口',
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <span className="flex items-center gap-1.5">
            <a href={`http://127.0.0.1:${r.port}/`} target="_blank" rel="noopener noreferrer" className="font-mono tabular-nums hover:text-brand hover:underline">
              {r.port}
            </a>
            {shouldAlienate(r) && (
              <Hint text={r.isDefault ? '框架默认端口, 并行开发时最容易撞车; 用 webx run 换到面板分配的高位端口' : '低位端口; 新服务交给面板分配高位端口'}>
                <Badge variant="outline" dot="warning">
                  该异化
                </Badge>
              </Hint>
            )}
          </span>
        ),
      },
      {
        id: 'project',
        header: '项目',
        enableSorting: false,
        cell: ({ row: { original: r } }) =>
          r.project ? (
            <Link to={href({ page: 'services' }, { project: r.project })} className="text-muted-foreground hover:text-brand hover:underline">
              {r.project}
            </Link>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'online',
        header: '在线',
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <Badge variant="outline" dot={r.listening ? 'success' : 'muted'}>
            {r.listening ? `在监听${r.pid ? ` · PID ${r.pid}` : ''}` : '没在监听'}
          </Badge>
        ),
      },
      {
        id: 'actions',
        header: '',
        enableSorting: false,
        cell: ({ row: { original: r } }) =>
          !r.service && r.listening ? (
            <div className="flex justify-end">
              <Button size="xs" variant="outline" onClick={() => setQuery({ register: r.port })}>
                <BookmarkPlus /> 登记为外部服务
              </Button>
            </div>
          ) : null,
      },
    ],
    [setQuery],
  );

  const [lo, hi] = data?.range ?? [0, 0];
  const size = hi - lo + 1;
  return (
    <>
      <PageHeader title="地址簿" description="名字代替端口: 每个在监听或已登记的端口对应到谁; 新服务的端口由面板从高位段分配">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            size="sm"
            className="w-60"
            leading={<Search />}
            value={query.get('q') ?? ''}
            onChange={(e) => setQuery({ q: e.target.value }, { replace: true })}
            placeholder="名字或端口"
            spellCheck={false}
          />
          <ChipGroup size="sm" value={show || null} all="全部" allCount={all.length} zeroCount="dim" onValueChange={(v) => setQuery({ show: v })}>
            <Chip value="registered" count={counts.registered}>
              已登记
            </Chip>
            <Chip value="external" count={counts.external}>
              外部
            </Chip>
            <Chip value="alienate" count={counts.alienate}>
              该异化
            </Chip>
          </ChipGroup>
        </div>
      </PageHeader>
      {data && (
        <Section title="分配段" description={`面板给新服务分配 ${lo}-${hi} 里的空闲端口, 同名服务永远拿回同一个`}>
          <div className="flex items-center gap-3">
            <Progress value={size > 0 ? (data.rangeUsed / size) * 100 : 0} className="flex-1" />
            <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
              {data.rangeUsed} / {size}
            </span>
          </div>
        </Section>
      )}
      {res.loading ? (
        <Loading />
      ) : res.error && !data ? (
        <EmptyState tone="destructive" title="读不到地址簿" description={res.error} />
      ) : rows.length === 0 ? (
        <EmptyState title="没有匹配的端口" description="换个名字或端口试试" />
      ) : (
        <DataTable data={rows} columns={columns} getRowId={(r) => String(r.port)} density="compact" pageSize={300} aria-label="地址簿" />
      )}
      {Number.isInteger(registering) && registering > 0 && <RegisterDialog key={registering} port={registering} onClose={() => setQuery({ register: undefined }, { replace: true })} />}
    </>
  );
}
