// New / edit form: name, command and folder up front, the port comes from the panel; the rest sits under "高级" (?advanced=1).
// Deploy fields (env, preStart, timeouts) are sent as null when cleared on edit, because the server keeps a field that is omitted
import { useState, type ChangeEvent } from 'react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@hx/ui/ui/accordion';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Button } from '@hx/ui/ui/button';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { Textarea } from '@hx/ui/ui/textarea';
import { StatefulButton } from '@hx/ui/interactions';
import { createService, updateService } from '../../data/actions';
import { useQuery } from '../../router';
import type { RegisterRequest, ServiceView } from '../../types';
import { duplicateKeys, KeyValueList, toRecord, toRows, type KvRow } from '../../ui/KeyValueList';

interface FormValues {
  name: string;
  startCommand: string;
  workdir: string;
  port: string;
  project: string;
  description: string;
  host: string;
  protocol: 'http' | 'https';
  path: string;
  healthPath: string;
  preStart: string;
  env: KvRow[];
  stopTimeoutSec: string;
  readyTimeoutSec: string;
}

const EMPTY: FormValues = {
  name: '',
  startCommand: '',
  workdir: '',
  port: '',
  project: '',
  description: '',
  host: '127.0.0.1',
  protocol: 'http',
  path: '',
  healthPath: '',
  preStart: '',
  env: [],
  stopTimeoutSec: '',
  readyTimeoutSec: '',
};

const secText = (ms: number | undefined) => (ms === undefined ? '' : String(ms / 1000));

function fromService(s: ServiceView): FormValues {
  return {
    name: s.name,
    startCommand: s.startCommand ?? '',
    workdir: s.workdir ?? '',
    port: String(s.port),
    // The snapshot only carries the resolved project, so the field starts blank and blank keeps what is stored
    project: '',
    description: s.description ?? '',
    host: s.host,
    protocol: s.protocol,
    path: s.path ?? '',
    healthPath: s.healthPath ?? '',
    preStart: s.preStart ?? '',
    env: toRows(s.env),
    stopTimeoutSec: secText(s.stopTimeoutMs),
    readyTimeoutSec: secText(s.readyTimeoutMs),
  };
}

function toRequest(v: FormValues, editing: boolean): Omit<RegisterRequest, 'port'> & { port?: number } {
  const opt = (x: string) => x.trim() || undefined;
  const cleared = editing ? null : undefined;
  const ms = (x: string) => (x.trim() ? Math.round(Number(x) * 1000) : cleared);
  const env = toRecord(v.env);
  return {
    name: v.name.trim(),
    port: v.port.trim() ? Number(v.port) : undefined,
    host: v.host.trim() || '127.0.0.1',
    protocol: v.protocol,
    path: opt(v.path),
    healthPath: opt(v.healthPath),
    description: opt(v.description),
    workdir: opt(v.workdir),
    startCommand: opt(v.startCommand),
    project: opt(v.project),
    preStart: v.preStart.trim() || cleared,
    env: Object.keys(env).length > 0 ? env : cleared,
    stopTimeoutMs: ms(v.stopTimeoutSec),
    readyTimeoutMs: ms(v.readyTimeoutSec),
  };
}

type TextKey = Exclude<keyof FormValues, 'env'>;

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function RegisterForm({ editing, onDone }: { editing?: ServiceView; onDone: (name?: string) => void }) {
  const [form, setForm] = useState<FormValues>(() => (editing ? fromService(editing) : EMPTY));
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useQuery();
  const advanced = query.get('advanced') === '1';
  const set = (k: TextKey) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const text = (k: TextKey) => ({ value: form[k], onChange: (e: ChangeEvent<HTMLInputElement>) => set(k)(e.target.value), spellCheck: false });

  const setErr = (m: string) => {
    setError(m);
    return m;
  };

  const submit = async () => {
    const name = form.name.trim();
    if (!editing && !NAME_RE.test(name)) throw new Error(setErr('名字仅支持字母/数字/中划线/点, 且不能以符号开头'));
    if (!editing && !form.startCommand.trim()) throw new Error(setErr('请填写启动命令; 已经在跑的外部服务去「地址簿」登记'));
    if (form.startCommand.trim() && !form.workdir.trim().startsWith('/')) throw new Error(setErr('项目路径必须是绝对路径'));
    const port = Number(form.port);
    if (form.port.trim() && !(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new Error(setErr('端口必须是 1-65535 的整数, 或留空让面板分配'));
    if (editing && !form.port.trim()) throw new Error(setErr('已有服务的端口不能留空'));
    const dup = duplicateKeys(form.env);
    if (dup.length > 0) throw new Error(setErr(`环境变量重复: ${dup.join(', ')}`));
    for (const [label, v, min] of [['停止宽限', form.stopTimeoutSec, 0], ['就绪等待', form.readyTimeoutSec, 0.5]] as const) {
      const n = Number(v);
      if (v.trim() && !(Number.isFinite(n) && n >= min && n <= 600)) throw new Error(setErr(`${label}必须是 ${min}-600 秒`));
    }
    setError(null);
    try {
      if (editing) {
        const { name: _name, port: p, ...rest } = toRequest(form, true);
        await updateService(editing.name, { ...rest, port: p ?? editing.port, pinned: editing.pinned });
        onDone(editing.name);
      } else {
        const s = await createService(toRequest(form, false));
        onDone(s.name);
      }
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => e.preventDefault()}>
      <Field
        label="名字"
        required={!editing}
        description={editing ? '名字是主键, 不可修改; 要改名请移除后重新添加' : '服务的身份: 日志文件名, /proxy/<名字>/ 路径, 地址簿里也按它找'}
      >
        <Input {...text('name')} placeholder="my-blog" disabled={Boolean(editing)} />
      </Field>
      <Field label="启动命令" required={!editing} description="在项目路径下用 bash -lc 执行; 端口从 $PORT 读 (或写 {port}), 不要写死">
        <Input {...text('startCommand')} placeholder="npm run dev -- --port $PORT" className="font-mono" />
      </Field>
      <Field label="项目路径" required={!editing} description="绝对路径; git 根目录就是它所在的项目, 服务列表按项目分组">
        <Input {...text('workdir')} placeholder="/home/hx/code/my-project" className="font-mono" />
      </Field>
      {editing && (
        <Field label="端口" description="改端口会让旧链接失效; 一般不需要动">
          <Input value={form.port} onChange={(e) => set('port')(e.target.value.replace(/\D/g, ''))} inputMode="numeric" className="font-mono" />
        </Field>
      )}

      <Accordion type="single" collapsible value={advanced ? 'advanced' : ''} onValueChange={(v) => setQuery({ advanced: v ? 1 : undefined }, { replace: true })}>
        <AccordionItem value="advanced">
          <AccordionTrigger>高级</AccordionTrigger>
          <AccordionContent className="flex flex-col gap-4 pt-1">
            {!editing && (
              <Field label="端口" description="留空 = 面板从高位段分配一个专属端口 (推荐); 只有对接必须固定端口的东西才填">
                <Input value={form.port} onChange={(e) => set('port')(e.target.value.replace(/\D/g, ''))} inputMode="numeric" placeholder="自动分配" className="font-mono" />
              </Field>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="项目" description={editing ? '留空 = 保持不变' : '留空 = git 根目录名'}>
                <Input {...text('project')} placeholder={editing?.project ?? '自动'} />
              </Field>
              <Field label="描述">
                <Input {...text('description')} placeholder="这个服务是干什么的" spellCheck />
              </Field>
            </div>
            <div className="grid grid-cols-[1fr_7rem] gap-3">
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
            <div className="grid grid-cols-2 gap-3">
              <Field label="根路径" description="服务挂在子路径时填写">
                <Input {...text('path')} placeholder="/api" />
              </Field>
              <Field label="健康检查路径" description="默认 /, 任何 500 以下的回应都算在线">
                <Input {...text('healthPath')} placeholder="/" />
              </Field>
            </div>
            <Field label="启动前构建 (preStart)" description="每次启动前在项目路径下执行, 非零退出则不启动; 看护的崩溃重启不跑它">
              <Textarea value={form.preStart} onChange={(e) => set('preStart')(e.target.value)} placeholder="npm ci && npm run build" rows={2} className="font-mono" spellCheck={false} />
            </Field>
            <Field label="环境变量" description="追加给构建与服务进程; 会原样出现在服务列表接口里, 真正的秘密请用凭据">
              <KeyValueList rows={form.env} onChange={(env) => setForm((f) => ({ ...f, env }))} keyPlaceholder="NODE_ENV" valuePlaceholder="production" addLabel="添加变量" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="就绪等待 (秒)" description="启动后等端口应答的时长, 留空 = 8">
                <Input value={form.readyTimeoutSec} onChange={(e) => set('readyTimeoutSec')(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" placeholder="8" />
              </Field>
              <Field label="停止宽限 (秒)" description="SIGTERM 到 SIGKILL 之间, 留空 = 5">
                <Input value={form.stopTimeoutSec} onChange={(e) => set('stopTimeoutSec')(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" placeholder="5" />
              </Field>
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>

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
          {editing ? '保存修改' : '添加并启动'}
        </StatefulButton>
      </div>
    </form>
  );
}
