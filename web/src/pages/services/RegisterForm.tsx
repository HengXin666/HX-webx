// Register / edit form. In edit mode the name is locked: it is the registry key, the log file name and what groups refer to
import { useState, type ChangeEvent } from 'react';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Button } from '@hx/ui/ui/button';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { StatefulButton } from '@hx/ui/interactions';
import { checkPort, registerService, updateService } from '../../data/actions';
import type { RegisterRequest, ServiceView } from '../../types';

interface FormValues {
  name: string;
  port: string;
  host: string;
  protocol: 'http' | 'https';
  path: string;
  healthPath: string;
  description: string;
  workdir: string;
  startCommand: string;
  icon: string;
  ttlMs: string;
}

const EMPTY: FormValues = {
  name: '',
  port: '',
  host: '127.0.0.1',
  protocol: 'http',
  path: '',
  healthPath: '',
  description: '',
  workdir: '',
  startCommand: '',
  icon: '',
  ttlMs: '',
};

function fromService(s: ServiceView): FormValues {
  return {
    name: s.name,
    port: String(s.port),
    host: s.host,
    protocol: s.protocol,
    path: s.path ?? '',
    healthPath: s.healthPath ?? '',
    description: s.description ?? '',
    workdir: s.workdir ?? '',
    startCommand: s.startCommand ?? '',
    icon: s.icon ?? '',
    ttlMs: s.ttlMs > 0 ? String(s.ttlMs) : '',
  };
}

function toRequest(v: FormValues): RegisterRequest {
  const opt = (x: string) => x.trim() || undefined;
  return {
    name: v.name.trim(),
    port: Number(v.port),
    host: v.host.trim() || '127.0.0.1',
    protocol: v.protocol,
    path: opt(v.path),
    healthPath: opt(v.healthPath),
    description: opt(v.description),
    workdir: opt(v.workdir),
    startCommand: opt(v.startCommand),
    icon: opt(v.icon),
    source: 'manual',
    ttlMs: v.ttlMs.trim() ? Number(v.ttlMs) : 0,
  };
}

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function RegisterForm({ editing, onDone }: { editing?: ServiceView; onDone: (name?: string) => void }) {
  const [form, setForm] = useState<FormValues>(() => (editing ? fromService(editing) : EMPTY));
  const [error, setError] = useState<string | null>(null);
  const [portInfo, setPortInfo] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof FormValues) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const text = (k: keyof FormValues) => ({ value: form[k], onChange: (e: ChangeEvent<HTMLInputElement>) => set(k)(e.target.value), spellCheck: false });
  const port = Number(form.port);
  const portValid = Number.isInteger(port) && port >= 1 && port <= 65535;

  const setErr = (m: string) => {
    setError(m);
    return m;
  };

  const submit = async () => {
    if (!editing && !form.name.trim()) throw new Error(setErr('请填写注册名'));
    if (!editing && !NAME_RE.test(form.name.trim())) throw new Error(setErr('注册名仅支持字母/数字/中划线/点, 且不能以符号开头'));
    if (!portValid) throw new Error(setErr('端口必须是 1-65535 的整数'));
    setError(null);
    try {
      if (editing) {
        const { name: _name, ...rest } = toRequest(form);
        await updateService(editing.name, rest);
        onDone(editing.name);
      } else {
        const s = await registerService(toRequest(form));
        onDone(s.name);
      }
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  };

  const probe = async () => {
    if (!portValid) return setPortInfo({ ok: false, text: '请输入有效端口' });
    try {
      const msg = await checkPort(port, editing?.name);
      setPortInfo(msg ? { ok: false, text: msg } : { ok: true, text: `端口 ${port} 空闲, ${editing ? '可以保存' : '可以注册'}` });
    } catch (e) {
      setPortInfo({ ok: false, text: `查询失败: ${(e as Error).message}` });
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
      }}
    >
      <Field
        label="注册名"
        required={!editing}
        description={editing ? '注册名不可修改 (主键, 也是日志文件名与服务组的引用键); 要改名请移除后重新注册' : '唯一标识, 也是日志文件名和 /proxy/<名字>/ 的路径'}
      >
        <Input {...text('name')} placeholder="my-blog" disabled={Boolean(editing)} />
      </Field>
      <div className="grid grid-cols-[1fr_1fr_7rem] gap-3">
        <Field label="端口" required>
          <Input value={form.port} onChange={(e) => set('port')(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="8080" />
        </Field>
        <Field label="主机">
          <Input {...text('host')} placeholder="127.0.0.1" />
        </Field>
        <Field label="协议">
          <Select value={form.protocol} onValueChange={set('protocol')}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="http">http</SelectItem>
              <SelectItem value="https">https</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <StatefulButton type="button" size="sm" variant="outline" action={probe} pendingLabel="查询中">
          检查端口占用
        </StatefulButton>
        {portInfo && <span className={portInfo.ok ? 'text-xs text-success' : 'text-xs text-warning'}>{portInfo.text}</span>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="根路径" description="服务挂在子路径时填写">
          <Input {...text('path')} placeholder="/api" />
        </Field>
        <Field label="健康检查路径" description="默认 /">
          <Input {...text('healthPath')} placeholder="/healthz" />
        </Field>
      </div>
      <Field label="描述">
        <Input {...text('description')} placeholder="这个服务是干什么的" spellCheck />
      </Field>
      <Field label="项目路径" description="绝对路径; 作为「启动」的工作目录, 也能用 VSCode 一键打开">
        <Input {...text('workdir')} placeholder="/home/hx/code/my-project" className="font-mono" />
      </Field>
      <Field label="启动命令" description="在项目路径下用 bash -lc 执行; 配了就能在面板一键启动与看护">
        <Input {...text('startCommand')} placeholder="./run.sh start" className="font-mono" />
      </Field>
      <Field label="图标地址" description="留空自动发现 (PWA manifest, 再找 favicon); 只在想覆盖时填">
        <Input {...text('icon')} placeholder="https://… 或相对本服务的路径" />
      </Field>
      <Field label="TTL 毫秒" description="0 或留空 = 长期有效; 例如 3600000 = 1 小时后自动下线">
        <Input value={form.ttlMs} onChange={(e) => set('ttlMs')(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="0" />
      </Field>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => onDone(editing?.name)}>
          取消
        </Button>
        <StatefulButton type="button" action={submit} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
          {editing ? '保存修改' : '注册'}
        </StatefulButton>
      </div>
    </form>
  );
}
