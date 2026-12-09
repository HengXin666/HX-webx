// Port lookup; ?port=<n> runs the query so a lookup can be linked to
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Input } from '@hx/ui/ui/input';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemMeta, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { Search, Terminal } from 'lucide-react';
import { useResource } from '../../data/store';
import { serviceHref } from '../../route';
import { Link, useQuery } from '../../router';
import type { PortQueryResult } from '../../types';
import { Loading, PageHeader, Section } from '../../ui/kit';
import { ServiceIcon } from '../../ui/ServiceIcon';

export function PortsPage() {
  const [query, setQuery] = useQuery();
  const current = query.get('port') ?? '';
  const [draft, setDraft] = useState(current);
  const port = Number(current);
  const valid = Number.isInteger(port) && port >= 1 && port <= 65535;
  const res = useResource<PortQueryResult>(valid ? `port/${port}` : null, 10_000);
  const r = res.data;
  return (
    <>
      <PageHeader title="端口" description="注册前先查端口冲突, 或排查某个端口被谁占了">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ port: draft.replace(/\D/g, '') });
          }}
        >
          <Input size="sm" className="w-48 font-mono" leading={<Search />} value={draft} onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="端口, 例如 8080" />
          <Button size="sm" type="submit" disabled={!draft}>
            查询
          </Button>
        </form>
      </PageHeader>
      {current && !valid && (
        <Alert variant="warning">
          <AlertDescription>请输入 1-65535 的端口</AlertDescription>
        </Alert>
      )}
      {valid && res.loading && <Loading rows={1} />}
      {res.error && !r && (
        <Alert variant="destructive">
          <AlertDescription>{res.error}</AlertDescription>
        </Alert>
      )}
      {valid && r && (
        <>
          <Alert variant={r.used ? 'warning' : 'success'}>
            <AlertTitle>{r.used ? `端口 ${r.port} 已被占用` : `端口 ${r.port} 空闲`}</AlertTitle>
            {r.used && r.services.length === 0 && r.processes.length === 0 && <AlertDescription>端口被占用但未在注册表/进程列表中找到详情</AlertDescription>}
          </Alert>
          {r.services.length > 0 && (
            <Section title="已注册">
              <ItemGroup>
                {r.services.map((s) => (
                  <Item key={s.name}>
                    <ItemMedia>
                      <ServiceIcon svc={s} size="sm" />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle className="font-mono">
                        <ItemTrigger asChild>
                          <Link to={serviceHref(s.name)}>{s.name}</Link>
                        </ItemTrigger>
                      </ItemTitle>
                      <ItemDescription className="font-mono">
                        {s.protocol}://{s.host}:{s.port}
                        {s.path ?? ''}
                      </ItemDescription>
                    </ItemContent>
                    <ItemMeta>
                      <Badge variant="outline" dot={s.online ? 'success' : 'muted'}>
                        {s.online ? '在线' : '离线'}
                      </Badge>
                    </ItemMeta>
                  </Item>
                ))}
              </ItemGroup>
            </Section>
          )}
          {r.processes.length > 0 && (
            <Section title="监听进程">
              <ItemGroup>
                {r.processes.map((p) => (
                  <Item key={p.pid}>
                    <ItemMedia variant="icon">
                      <Terminal />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle className="font-mono">PID {p.pid}</ItemTitle>
                      <ItemDescription className="font-mono">{[p.command, ...p.args].join(' ')}</ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            </Section>
          )}
        </>
      )}
    </>
  );
}
