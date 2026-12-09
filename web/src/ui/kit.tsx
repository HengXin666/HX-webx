// Small compositions of HX-UI parts the pages share
import type { ComponentProps, ReactNode } from 'react';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@hx/ui/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyMedia, EmptyTitle } from '@hx/ui/ui/empty';
import { Item, ItemContent, ItemGroup, ItemMeta, ItemTitle } from '@hx/ui/ui/item';
import { Skeleton } from '@hx/ui/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@hx/ui/ui/tooltip';
import { cn } from '@hx/ui/utils';
import { CircleAlert, Inbox } from 'lucide-react';
import type { StateView, Tone } from '../domain/runState';
import { Link } from '../router';

const DOT: Record<Tone, 'success' | 'warning' | 'destructive' | 'info' | 'muted'> = {
  success: 'success',
  warning: 'warning',
  destructive: 'destructive',
  info: 'info',
  muted: 'muted',
};

export function StatusBadge({ view, live, className }: { view: StateView; live?: boolean; className?: string }) {
  const badge = (
    <Badge variant="outline" dot={DOT[view.tone]} live={live} className={className}>
      {view.text}
    </Badge>
  );
  return view.title ? <Hint text={view.title}>{badge}</Hint> : badge;
}

export function Hint({ text, children }: { text: ReactNode; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="max-w-80">{text}</TooltipContent>
    </Tooltip>
  );
}

export function PageHeader({ title, description, actions, children }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function Section({
  title,
  description,
  action,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <Card className={cn('gap-3 py-4', className)}>
      {(title || action) && (
        <CardHeader className="px-4">
          {title && <CardTitle className="text-sm">{title}</CardTitle>}
          {description && <CardDescription className="text-xs">{description}</CardDescription>}
          {action && <CardAction className="flex flex-wrap items-center gap-2">{action}</CardAction>}
        </CardHeader>
      )}
      <CardContent className={flush ? 'px-0' : 'px-4'}>{children}</CardContent>
    </Card>
  );
}

export function MetaList({ rows }: { rows: Array<[ReactNode, ReactNode] | false | null | undefined> }) {
  return (
    <ItemGroup size="sm">
      {rows.filter(Boolean).map((row, i) => {
        const [k, v] = row as [ReactNode, ReactNode];
        return (
          <Item key={i}>
            <ItemContent className="max-w-28 shrink-0 text-muted-foreground">{k}</ItemContent>
            <ItemTitle className="min-w-0 flex-1 font-normal whitespace-normal break-words">{v}</ItemTitle>
          </Item>
        );
      })}
    </ItemGroup>
  );
}

export function LinkButton({ to, children, ...props }: { to: string } & ComponentProps<typeof Button>) {
  return (
    <Button asChild {...props}>
      <Link to={to}>{children}</Link>
    </Button>
  );
}

export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-busy>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-16 w-full" />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon,
  tone,
  compact,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  tone?: 'muted' | 'brand' | 'destructive' | 'warning' | 'success';
  compact?: boolean;
}) {
  return (
    <Empty size={compact ? 'compact' : 'page'} variant="outline">
      <EmptyMedia variant="icon" tone={tone ?? 'muted'}>
        {icon ?? (tone === 'destructive' ? <CircleAlert /> : <Inbox />)}
      </EmptyMedia>
      <EmptyTitle>{title}</EmptyTitle>
      {description && <EmptyDescription>{description}</EmptyDescription>}
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

export { ItemMeta };
