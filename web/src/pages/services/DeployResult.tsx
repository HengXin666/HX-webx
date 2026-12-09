// Step results of the last redeploy started from this tab: pull, preStart, stop, start, each with its time and message
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMeta, ItemTitle } from '@hx/ui/ui/item';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { clearDeployRecord, useDeployRecord } from '../../data/platformActions';
import { fmtClock } from '../../domain/format';
import type { RedeployStep } from '../../platformTypes';
import { serviceHref } from '../../route';
import { LinkButton } from '../../ui/kit';

const STEP_LABEL: Record<RedeployStep['step'], string> = { pull: '拉取代码', preStart: '构建 (preStart)', stop: '停止旧进程', start: '启动' };

export function DeployResult({ name }: { name: string }) {
  const rec = useDeployRecord(name);
  if (!rec) return null;
  const { result } = rec;
  const failed = result.steps.find((s) => !s.ok);
  return (
    <Alert variant={result.ok ? 'success' : 'destructive'}>
      {result.ok ? <CircleCheck /> : <CircleAlert />}
      <AlertTitle>
        {result.ok ? '重新部署完成' : `重新部署失败于「${STEP_LABEL[failed?.step ?? 'start']}」`} · {fmtClock(rec.at)}
        {result.commit && <span className="ml-2 font-mono text-xs text-muted-foreground">{result.commit}</span>}
      </AlertTitle>
      <AlertDescription>
        {!result.ok && failed?.step !== 'stop' && failed?.step !== 'start' && <p className="mb-2">旧实例没有被停止, 仍在按原版本运行</p>}
        <ItemGroup size="sm" className="w-full">
          {result.steps.map((s) => (
            <Item key={s.step}>
              <Badge variant="outline" dot={s.ok ? 'success' : 'destructive'} className="w-32 justify-start">
                {STEP_LABEL[s.step]}
              </Badge>
              <ItemContent className="min-w-0">
                <ItemTitle className="sr-only">{STEP_LABEL[s.step]}</ItemTitle>
                <ItemDescription lines={3} className="font-mono text-xs whitespace-pre-wrap">
                  {s.message}
                </ItemDescription>
              </ItemContent>
              <ItemMeta className="tabular-nums">{(s.durationMs / 1000).toFixed(1)}s</ItemMeta>
            </Item>
          ))}
        </ItemGroup>
      </AlertDescription>
      <AlertAction className="flex gap-1">
        {!result.ok && (
          <LinkButton to={serviceHref(name, 'logs')} size="xs" variant="outline">
            看日志
          </LinkButton>
        )}
        <Button size="icon-xs" variant="ghost" aria-label="收起部署结果" onClick={() => clearDeployRecord(name)}>
          <X />
        </Button>
      </AlertAction>
    </Alert>
  );
}
