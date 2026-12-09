// Editable list of key / value rows (env vars, webhook headers). Rows are kept as an array so a half-typed or duplicate key
// does not lose the other row while the user is still typing
import { Button } from '@hx/ui/ui/button';
import { Input } from '@hx/ui/ui/input';
import { Plus, X } from 'lucide-react';

export interface KvRow {
  key: string;
  value: string;
}

export const toRows = (o: Record<string, string> | undefined): KvRow[] => Object.entries(o ?? {}).map(([key, value]) => ({ key, value }));

// Blank keys are dropped; the first of two equal keys wins, the same as the form shows it first
export function toRecord(rows: KvRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    const k = r.key.trim();
    if (k && !(k in out)) out[k] = r.value;
  }
  return out;
}

export function duplicateKeys(rows: KvRow[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const r of rows) {
    const k = r.key.trim();
    if (!k) continue;
    if (seen.has(k)) dup.add(k);
    seen.add(k);
  }
  return [...dup];
}

export function KeyValueList({
  rows,
  onChange,
  keyPlaceholder = 'KEY',
  valuePlaceholder = 'value',
  addLabel = '添加一行',
  valueHint,
}: {
  rows: KvRow[];
  onChange: (rows: KvRow[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  addLabel?: string;
  // Placeholder for a row whose value is the server's mask
  valueHint?: (row: KvRow) => string | undefined;
}) {
  const set = (i: number, patch: Partial<KvRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-1.5">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-1.5">
          <Input
            size="sm"
            className="font-mono"
            value={r.key}
            placeholder={keyPlaceholder}
            spellCheck={false}
            aria-label="名称"
            onChange={(e) => set(i, { key: e.target.value })}
          />
          <Input
            size="sm"
            className="font-mono"
            value={r.value}
            placeholder={valueHint?.(r) ?? valuePlaceholder}
            spellCheck={false}
            aria-label={`${r.key || '这一行'} 的值`}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          <Button type="button" size="icon-xs" variant="ghost" aria-label="删除这一行" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            <X />
          </Button>
        </div>
      ))}
      <div>
        <Button type="button" size="xs" variant="outline" onClick={() => onChange([...rows, { key: '', value: '' }])}>
          <Plus /> {addLabel}
        </Button>
      </div>
    </div>
  );
}
