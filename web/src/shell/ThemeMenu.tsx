// Light / dark / system and the accent color; the near-black accents are left out on purpose
import { Button } from '@hx/ui/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@hx/ui/ui/dropdown-menu';
import { useTheme, type ThemeAccent, type ThemeMode } from '@hx/ui/theme';
import { Moon, Sun } from 'lucide-react';

export const ACCENTS: { value: ThemeAccent; label: string }[] = [
  { value: 'indigo', label: '靛蓝' },
  { value: 'emerald', label: '翡翠' },
  { value: 'rose', label: '玫红' },
  { value: 'amber', label: '琥珀' },
];

export const MODES: { value: ThemeMode; label: string }[] = [
  { value: 'light', label: '亮色' },
  { value: 'dark', label: '暗色' },
  { value: 'system', label: '跟随系统' },
];

export function ThemeMenu() {
  const { mode, accent, resolved, setMode, setAccent } = useTheme();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="主题">
          {resolved === 'dark' ? <Moon /> : <Sun />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuLabel>外观</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={mode} onValueChange={(v) => setMode(v as ThemeMode)}>
          {MODES.map((m) => (
            <DropdownMenuRadioItem key={m.value} value={m.value}>
              {m.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>强调色</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={accent} onValueChange={(v) => setAccent(v as ThemeAccent)}>
          {ACCENTS.map((a) => (
            <DropdownMenuRadioItem key={a.value} value={a.value}>
              {a.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
