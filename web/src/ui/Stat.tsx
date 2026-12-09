// Number tile. @hx/ui ships StatTile in its source but not in the built dist this panel links, so it is composed from Card
import type { ReactNode } from 'react';
import { Card } from '@hx/ui/ui/card';
import { cn } from '@hx/ui/utils';

export function Stat({
  label,
  value,
  extra,
  icon,
  color = 'var(--chart-1)',
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  extra?: ReactNode;
  icon?: ReactNode;
  color?: string;
  className?: string;
}) {
  return (
    <Card className={cn('min-w-0 gap-1.5 p-3 shadow-none', className)}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground [&>svg]:size-3.5">
        {icon && <span style={{ color }} className="[&>svg]:size-3.5">{icon}</span>}
        <span className="truncate">{label}</span>
      </div>
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span className="font-mono text-xl leading-none font-semibold tabular-nums">{value}</span>
        {extra && <span className="truncate text-xs text-muted-foreground">{extra}</span>}
      </div>
    </Card>
  );
}
