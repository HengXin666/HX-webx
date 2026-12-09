// Polls the log tail only while this tab is mounted; ?tail picks how many lines
import { useMemo } from 'react';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Chip, ChipGroup } from '@hx/ui/ui/chip-group';
import { VirtualList } from '@hx/ui/ui/virtual-list';
import { RefreshCw } from 'lucide-react';
import { useResource } from '../../data/store';
import { useQuery } from '../../router';
import type { LogResult, ServiceView } from '../../types';
import { EmptyState } from '../../ui/kit';

const TAILS = ['200', '400', '1000', '3000'];
const POLL_MS = 3000;

export function ServiceLogsTab({ svc }: { svc: ServiceView }) {
  const [query, setQuery] = useQuery();
  const tail = TAILS.includes(query.get('tail') ?? '') ? query.get('tail')! : '400';
  const logs = useResource<LogResult>(`logs/${svc.name}?tail=${tail}`, POLL_MS);
  const lines = useMemo(() => {
    const c = (logs.data?.content ?? '').replace(/\n+$/, '');
    return c.trim() ? c.split('\n') : [];
  }, [logs.data]);
  const d = logs.data;
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="outline" dot={svc.run.state === 'running' ? 'success' : 'muted'}>
          {svc.run.state === 'running' ? '运行中' : '未运行'}
        </Badge>
        {svc.run.pid !== null && <span>PID {svc.run.pid}</span>}
        <span className="truncate font-mono">{d?.logFile ?? svc.run.logFile ?? '没有日志文件'}</span>
        {d && (
          <span>
            {(d.size / 1024).toFixed(1)} KB · {lines.length} 行
          </span>
        )}
        {d?.truncated && <Badge variant="outline" dot="warning">仅显示末尾</Badge>}
        <div className="ml-auto flex items-center gap-2">
          <ChipGroup size="sm" value={tail} onValueChange={(v) => setQuery({ tail: v === '400' ? '' : v }, { replace: true })}>
            {TAILS.map((t) => (
              <Chip key={t} value={t}>
                {t} 行
              </Chip>
            ))}
          </ChipGroup>
          <Button size="xs" variant="outline" onClick={logs.refresh}>
            <RefreshCw /> 刷新
          </Button>
        </div>
      </div>
      {logs.error && (
        <Alert variant="destructive">
          <AlertDescription>{logs.error}</AlertDescription>
        </Alert>
      )}
      {lines.length === 0 ? (
        <EmptyState
          compact
          title={d?.exists ? '日志为空' : '还没有日志'}
          description={d?.exists ? undefined : '该服务可能从未被面板启动过; 只有面板启动的进程才有日志文件'}
        />
      ) : (
        <VirtualList
          className="h-[62vh] rounded-lg border bg-muted/30 py-1 font-mono text-xs leading-5"
          items={lines}
          getKey={(_, i) => i}
          estimateSize={20}
          reverse
          renderItem={(line, i) => (
            <div className="flex gap-3 px-3 whitespace-pre-wrap break-all hover:bg-accent/40">
              <span className="w-9 shrink-0 text-right text-muted-foreground/60 select-none">{i + 1}</span>
              <span className="min-w-0">{line || ' '}</span>
            </div>
          )}
        />
      )}
      <p className="text-xs text-muted-foreground">每 {POLL_MS / 1000}s 自动刷新, 离开这个标签就停止</p>
    </div>
  );
}
