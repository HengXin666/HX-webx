// The app mascot, served from web/public; used wherever the app shows its own logo
import { Avatar, AvatarFallback, AvatarImage } from '@hx/ui/ui/avatar';
import { cn } from '@hx/ui/utils';

export function BrandMark({ className }: { className?: string }) {
  return (
    <Avatar className={cn('shrink-0 rounded-lg', className)} aria-hidden>
      <AvatarImage src="/icon-192.png" alt="" className="rounded-lg object-cover" draggable={false} />
      <AvatarFallback className="rounded-lg bg-brand text-xs font-semibold text-brand-foreground">HX</AvatarFallback>
    </Avatar>
  );
}
