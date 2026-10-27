import { useState } from 'react';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, cn } from '@hx/ui';
import type { PortQueryResult } from '../types';
import { ServiceIcon } from './ServiceIcon';

/**
 * 端口占用查询面板, 输入端口号后展示占用它的服务与进程.
 */
export function PortCheckPanel({
  onQuery,
}: {
  onQuery: (port: number) => Promise<PortQueryResult>;
}) {
  const [port, setPort] = useState('');
  const [result, setResult] = useState<PortQueryResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = async () => {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setError('请输入 1-65535 的端口');
      setResult(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setResult(await onQuery(p));
    } catch (e) {
      setError((e as Error).message);
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card variant="solid">
      <CardHeader>
        <CardTitle className="text-[15px] font-bold">端口占用查询</CardTitle>
        <CardDescription>
          AI 注册前先来这里查一下，避免端口冲突；也可以排查某个端口被谁占了
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-3.5">
        <div className="flex items-center gap-2.5">
          <Input
            value={port}
            onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
            placeholder="输入端口号，例如 8080"
            inputMode="numeric"
            spellCheck={false}
            className="h-9 w-[220px] font-mono"
            onKeyDown={(e) => {
              if (e.key === 'Enter') void query();
            }}
          />
          <Button variant="primary" onClick={query} disabled={busy || !port}>
            {busy ? '查询中…' : '查询'}
          </Button>
        </div>

        {error && <Alert variant="danger">{error}</Alert>}

        {result && (
          <div
            className={cn(
              'rounded-lg border px-3.5 py-3 text-[13px]',
              result.used ? 'border-destructive/30 bg-danger/10' : 'border-success/30 bg-success/10',
            )}
          >
            <div className="mb-2 font-bold text-foreground">
              {result.used ? `端口 ${result.port} 已被占用` : `端口 ${result.port} 空闲`}
            </div>

            {result.services.length > 0 && (
              <ul className="m-0 mt-1.5 flex list-none flex-col gap-[5px] p-0">
                {result.services.map((s) => (
                  <li key={s.name} className="flex items-center gap-2.5 text-[12.5px]">
                    <ServiceIcon svc={s} size={20} />
                    <span className="font-mono font-semibold text-foreground">{s.name}</span>
                    <code className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                      {s.protocol}://{s.host}:{s.port}{s.path ?? ''}
                    </code>
                    <Badge variant={s.online ? 'success' : 'secondary'}>
                      {s.online ? '在线' : '离线'}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}

            {result.processes.length > 0 && (
              <ul className="m-0 mt-1.5 flex list-none flex-col gap-[5px] p-0">
                {result.processes.map((p, i) => (
                  <li key={i} className="flex items-center gap-2.5 text-[12.5px]">
                    <span className="font-mono font-semibold text-warning">PID {p.pid}</span>
                    <code className="max-w-[60%] truncate font-mono text-xs text-muted-foreground">
                      {p.command}
                    </code>
                  </li>
                ))}
              </ul>
            )}

            {result.used && result.services.length === 0 && result.processes.length === 0 && (
              <p className="m-0 text-[12.5px] text-muted-foreground">
                端口被占用但未在注册表/进程列表中找到详情
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
