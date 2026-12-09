// Proxy credential broker: which registered services get credentials injected on /proxy, and editing them.
// Secrets are write-only; the server only ever returns a masked hint. ?edit=<service> opens the editor
import { useMemo, useState } from 'react';
import { DataTable, type ColumnDef } from '@hx/ui/data';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { ConfirmDialog } from '@hx/ui/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hx/ui/ui/dialog';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { StatefulButton } from '@hx/ui/interactions';
import { KeyRound, Pencil, Search, Trash2 } from 'lucide-react';
import { deleteCredential, saveCredential } from '../../data/actions';
import { useResource } from '../../data/store';
import { setQuery, useQuery } from '../../router';
import type { CredentialCoverage, CredentialListItem, CredentialType } from '../../types';
import { EmptyState, Loading, Section } from '../../ui/kit';

interface Row {
  service: string;
  registered: boolean;
  type: CredentialType | null;
  hint: string | null;
  note: string | null;
}

const TYPES: Record<CredentialType, { label: string; fields: Array<[string, string, boolean?]> }> = {
  bearer: { label: 'Bearer 令牌', fields: [['token', '令牌', true]] },
  basic: { label: 'Basic 认证', fields: [['username', '用户名'], ['password', '密码', true]] },
  header: { label: '自定义请求头', fields: [['name', '头名称'], ['value', '头的值', true]] },
  'form-login': {
    label: '表单登录 (换会话 Cookie)',
    fields: [['loginPath', '登录路径'], ['username', '用户名'], ['password', '密码', true], ['method', '方法 (POST/GET)'], ['contentType', 'Content-Type'], ['body', '请求体 (支持 {{username}} {{password}})'], ['cookieName', '会话 Cookie 名 (默认 SID)']],
  },
};

function Editor({ row, onClose }: { row: Row; onClose: () => void }) {
  const [type, setType] = useState<CredentialType>(row.type ?? 'bearer');
  const [values, setValues] = useState<Record<string, string>>({ note: row.note ?? '' });
  const submit = () => {
    const body: Record<string, unknown> = { type };
    for (const [k] of TYPES[type].fields) if (values[k]?.trim()) body[k] = values[k]!.trim();
    if (values.note?.trim()) body.note = values.note.trim();
    return saveCredential(row.service, body as { type: CredentialType }).then(onClose);
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>代填凭据 · {row.service}</DialogTitle>
          <DialogDescription>经 /proxy/{row.service}/ 访问时由面板注入; 保存后浏览器里再也看不到明文, 改动需重新填写密钥</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          {row.hint && (
            <Alert>
              <AlertDescription>当前: {row.hint}</AlertDescription>
            </Alert>
          )}
          <Field label="类型">
            <Select value={type} onValueChange={(v) => setType(v as CredentialType)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(TYPES) as CredentialType[]).map((t) => (
                  <SelectItem key={t} value={t}>
                    {TYPES[t].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {TYPES[type].fields.map(([k, label, secret]) => (
            <Field key={k} label={label}>
              <Input type={secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={values[k] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))} />
            </Field>
          ))}
          <Field label="备注">
            <Input value={values.note ?? ''} onChange={(e) => setValues((v) => ({ ...v, note: e.target.value }))} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <StatefulButton action={submit} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
            保存
          </StatefulButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CredentialsSection() {
  const coverage = useResource<CredentialCoverage>('coverage', 15_000);
  const list = useResource<CredentialListItem[]>('credentials', 15_000);
  const [query] = useQuery();
  const rows = useMemo<Row[]>(() => {
    const covered = (coverage.data?.items ?? []).map((i) => ({ service: i.name, registered: true, type: i.type, hint: i.hint, note: i.note }));
    const known = new Set(covered.map((r) => r.service));
    const orphans = (list.data ?? []).filter((c) => !known.has(c.service)).map((c) => ({ service: c.service, registered: false, type: c.type, hint: c.hint, note: c.note ?? null }));
    return [...covered, ...orphans].sort((a, b) => Number(Boolean(b.type)) - Number(Boolean(a.type)) || a.service.localeCompare(b.service));
  }, [coverage.data, list.data]);
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const shown = q ? rows.filter((r) => r.service.toLowerCase().includes(q)) : rows;
  const columns = useMemo<ColumnDef<Row>[]>(
    () => [
      {
        id: 'service',
        header: '服务',
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <span className="flex items-center gap-1.5 font-mono">
            {r.service}
            {!r.registered && <Badge variant="outline" dot="warning">未注册</Badge>}
          </span>
        ),
      },
      { id: 'type', header: '方式', enableSorting: false, cell: ({ row: { original: r } }) => (r.type ? <Badge variant="outline" dot="success">{TYPES[r.type].label}</Badge> : <Badge variant="outline" dot="muted">未接入</Badge>) },
      { id: 'hint', header: '凭据 (掩码)', enableSorting: false, cell: ({ row }) => <span className="font-mono text-xs text-muted-foreground">{row.original.hint ?? '—'}</span> },
      { id: 'note', header: '备注', enableSorting: false, cell: ({ row }) => <span className="text-xs text-muted-foreground">{row.original.note ?? ''}</span> },
      {
        id: 'actions',
        header: '',
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <div className="flex justify-end gap-1">
            <Button size="icon-xs" variant="ghost" aria-label={`编辑 ${r.service} 的凭据`} onClick={() => setQuery({ edit: r.service })}>
              <Pencil />
            </Button>
            {r.type && (
              <Button size="icon-xs" variant="ghost" aria-label={`删除 ${r.service} 的凭据`} onClick={() => setQuery({ confirm: 'delete-cred', target: r.service })}>
                <Trash2 />
              </Button>
            )}
          </div>
        ),
      },
    ],
    [],
  );
  if (coverage.loading) return <Loading rows={3} />;
  const editing = rows.find((r) => r.service === query.get('edit'));
  const deleting = query.get('confirm') === 'delete-cred' ? query.get('target') : null;
  return (
    <Section
      title="统一认证的代填凭据"
      description={`${coverage.data?.configuredCount ?? 0} / ${coverage.data?.total ?? 0} 个已注册服务接入; 没接入的服务经代理访问时仍会要求单独登录`}
      flush
      action={<Input size="sm" className="w-44" leading={<Search />} value={query.get('q') ?? ''} onChange={(e) => setQuery({ q: e.target.value }, { replace: true })} placeholder="服务名" />}
    >
      {coverage.error && !coverage.data ? (
        <div className="px-4">
          <EmptyState compact tone="destructive" icon={<KeyRound />} title="读不到凭据" description={coverage.error} />
        </div>
      ) : (
        <DataTable data={shown} columns={columns} getRowId={(r) => r.service} density="compact" pageSize={200} aria-label="代填凭据" />
      )}
      {editing && <Editor key={editing.service} row={editing} onClose={() => setQuery({ edit: undefined }, { replace: true })} />}
      {deleting && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setQuery({ confirm: undefined, target: undefined }, { replace: true })}
          title={`删除 ${deleting} 的代填凭据`}
          description="之后经代理访问它会重新要求登录"
          confirmLabel="删除"
          tone="destructive"
          onConfirm={() => deleteCredential(deleting)}
        />
      )}
    </Section>
  );
}
