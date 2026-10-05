import { useState } from 'react';
import {
 Button,
 Dialog,
 DialogContent,
 DialogFooter,
 DialogHeader,
 DialogTitle,
 Input,
 Select,
 SelectContent,
 SelectItem,
 SelectTrigger,
 SelectValue,
} from '@hx/ui';
import type { RegisterRequest } from '../types';

/**
 * 注册服务弹窗。
 *
 * 视觉层 2026-10-05 迁到 HX-UI：原来的「手写遮罩 `.modal-mask` + 手写卡片 `.modal`」
 * 换成 `Dialog`（受控 `open` / 关闭时调 `onClose`），输入走 `Input`、协议下拉走
 * `Select`、按钮走 `Button`；栏位标签与提示的排版从 `.field-label` / `.field-hint`
 * 两条 CSS 收敛成下面两个类常量。
 *
 * **没动的**：props 签名、`toRegisterRequest` 的映射、`validate` / `checkPort` 的
 * 校验判据、全部文案与 placeholder。
 */

/** 字段标签排版（原来是 `.field-label`） */
const LABEL = 'mb-1.5 block text-xs font-medium text-muted-foreground';
/** 字段提示排版（原来是 `.field-hint`），以及 footer 上方那类错误条（原来是 `.form-error`） */
const HINT = 'mt-1 block text-[11px] leading-relaxed text-muted-foreground/75';
const ERROR =
 'rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive';

export interface RegisterFormValues {
 name: string;
 port: string;
 host: string;
 protocol: 'http' | 'https';
 path: string;
 healthPath: string;
 description: string;
 /** 项目根目录绝对路径 (可选, 用于 VSCode 打开) */
 workdir: string;
 /** 启动命令 (可选, 在 workdir 下执行) */
 startCommand: string;
 /** 图标地址 (可选, 留空则自动发现) */
 icon: string;
 ttlMs: string;
}

export const EMPTY_FORM: RegisterFormValues = {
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

export function toRegisterRequest(v: RegisterFormValues): RegisterRequest {
 return {
 name: v.name.trim(),
 port: Number(v.port),
 host: v.host.trim() || '127.0.0.1',
 protocol: v.protocol,
 path: v.path.trim() || undefined,
 healthPath: v.healthPath.trim() || undefined,
 description: v.description.trim() || undefined,
 workdir: v.workdir.trim() || undefined,
 startCommand: v.startCommand.trim() || undefined,
 icon: v.icon.trim() || undefined,
 source: 'manual',
 ttlMs: v.ttlMs.trim() ? Number(v.ttlMs) : 0,
 };
}

export function RegisterModal({
 open,
 onClose,
 onSubmit,
 onCheckPort,
}: {
 open: boolean;
 onClose: () => void;
 onSubmit: (req: RegisterRequest) => Promise<void>;
 onCheckPort: (port: number) => Promise<string | null>;
}) {
 const [form, setForm] = useState<RegisterFormValues>(EMPTY_FORM);
 const [busy, setBusy] = useState(false);
 const [error, setError] = useState<string | null>(null);
 const [portInfo, setPortInfo] = useState<string | null>(null);
 const [checking, setChecking] = useState(false);

 if (!open) return null;

 const set = (k: keyof RegisterFormValues, v: string) => setForm((f) => ({ ...f, [k]: v }));

 const validate = (): string | null => {
 if (!form.name.trim()) return '请填写注册名';
 if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(form.name.trim())) {
 return '注册名仅支持字母/数字/中划线/点，且不能以符号开头';
 }
 const port = Number(form.port);
 if (!Number.isInteger(port) || port < 1 || port > 65535) return '端口必须是 1-65535 的整数';
 return null;
 };

 const checkPort = async () => {
 const port = Number(form.port);
 if (!Number.isInteger(port) || port < 1 || port > 65535) {
 setPortInfo('请输入有效端口');
 return;
 }
 setChecking(true);
 setPortInfo(null);
 try {
 const msg = await onCheckPort(port);
 setPortInfo(msg ?? `端口 ${port} 空闲，可以注册`);
 } catch (err) {
 setPortInfo(`查询失败: ${(err as Error).message}`);
 } finally {
 setChecking(false);
 }
 };

 const submit = async () => {
 const err = validate();
 if (err) {
 setError(err);
 return;
 }
 setBusy(true);
 setError(null);
 try {
 await onSubmit(toRegisterRequest(form));
 setForm(EMPTY_FORM);
 onClose();
 } catch (e) {
 setError((e as Error).message);
 } finally {
 setBusy(false);
 }
 };

 return (
 <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
 {/* max-h + overflow: 原来的 `.modal { max-height: 88vh; overflow-y: auto }`。
 窄屏用 max-w-[560px] 会顶到边, 所以再给一层 100%-2rem 的上限。 */}
 <DialogContent className="max-h-[88vh] max-w-[min(560px,calc(100%_-_2rem))] overflow-y-auto">
 <DialogHeader>
 <DialogTitle>注册新服务</DialogTitle>
 </DialogHeader>

 <div className="flex flex-col gap-3.5 py-1">
 <label className="block">
 <span className={LABEL}>注册名 *</span>
 <Input
 value={form.name}
 onChange={(e) => set('name', e.target.value)}
 placeholder="例如: my-blog"
 spellCheck={false}
 />
 <span className={HINT}>唯一标识，AI 或浏览器通过它访问你的服务（同时是日志文件名）</span>
 </label>

 <div className="flex flex-wrap items-end gap-3">
 <label className="block min-w-[120px] flex-1">
 <span className={LABEL}>端口 *</span>
 <Input
 value={form.port}
 onChange={(e) => set('port', e.target.value.replace(/\D/g, ''))}
 placeholder="8080"
 inputMode="numeric"
 />
 </label>
 <label className="block min-w-[120px] flex-1">
 <span className={LABEL}>主机</span>
 <Input
 value={form.host}
 onChange={(e) => set('host', e.target.value)}
 placeholder="127.0.0.1"
 spellCheck={false}
 />
 </label>
 <label className="block w-[110px] shrink-0">
 <span className={LABEL}>协议</span>
 <Select value={form.protocol} onValueChange={(v) => set('protocol', v)}>
 <SelectTrigger className="w-full">
 <SelectValue />
 </SelectTrigger>
 <SelectContent>
 <SelectItem value="http">http</SelectItem>
 <SelectItem value="https">https</SelectItem>
 </SelectContent>
 </Select>
 </label>
 </div>

 <div className="flex flex-wrap items-center gap-3">
 <Button size="sm" variant="outline" onClick={checkPort} disabled={checking}>
 {checking ? '查询中…' : '检查端口占用'}
 </Button>
 {portInfo && (
 <span
 className={`text-xs ${portInfo.startsWith('') ? 'text-emerald-400' : 'text-amber-400'}`}
 >
 {portInfo}
 </span>
 )}
 </div>

 <label className="block">
 <span className={LABEL}>根路径（可选）</span>
 <Input
 value={form.path}
 onChange={(e) => set('path', e.target.value)}
 placeholder="/api （服务挂在子路径时填写）"
 spellCheck={false}
 />
 </label>
 <label className="block">
 <span className={LABEL}>健康检查路径（可选）</span>
 <Input
 value={form.healthPath}
 onChange={(e) => set('healthPath', e.target.value)}
 placeholder="/healthz （默认 /）"
 spellCheck={false}
 />
 </label>
 <label className="block">
 <span className={LABEL}>描述（可选）</span>
 <Input
 value={form.description}
 onChange={(e) => set('description', e.target.value)}
 placeholder="这个服务是干什么的…"
 />
 </label>

 {/* 项目路径 + 启动命令 (用户 2026-09-13):
 填了之后卡片上会出现「VSCode 打开 / 复制路径 / 复制启动命令」。 */}
 <label className="block">
 <span className={LABEL}>项目路径（可选，绝对路径）</span>
 <Input
 value={form.workdir}
 onChange={(e) => set('workdir', e.target.value)}
 placeholder="/home/hx/code/my-project"
 spellCheck={false}
 />
 <span className={HINT}>填了就能在卡片上用 VSCode 一键打开、复制路径，并作为「启动」的工作目录</span>
 </label>
 <label className="block">
 <span className={LABEL}>启动命令（可选，配了就能在面板一键启动）</span>
 <Input
 value={form.startCommand}
 onChange={(e) => set('startCommand', e.target.value)}
 placeholder="./run.sh start"
 spellCheck={false}
 />
 <span className={HINT}>
 在「项目路径」下用 bash -lc 执行；可复制，也可以直接在卡片上点「启动」
 </span>
 </label>
 <label className="block">
 <span className={LABEL}>图标地址（可选，留空自动发现）</span>
 <Input
 value={form.icon}
 onChange={(e) => set('icon', e.target.value)}
 placeholder="留空则自动读取该服务的 favicon"
 spellCheck={false}
 />
 <span className={HINT}>
 服务端先找 PWA manifest、再找 favicon.ico；只有想覆盖时才填（绝对 URL 或相对本服务的路径）
 </span>
 </label>
 <label className="block">
 <span className={LABEL}>TTL 毫秒（可选，0 = 长期有效）</span>
 <Input
 value={form.ttlMs}
 onChange={(e) => set('ttlMs', e.target.value.replace(/\D/g, ''))}
 placeholder="例如 3600000 = 1 小时后自动下线"
 inputMode="numeric"
 />
 </label>

 {error && <div className={ERROR}>{error}</div>}
 </div>

 <DialogFooter>
 <Button variant="ghost" onClick={onClose}>取消</Button>
 <Button variant="primary" onClick={submit} disabled={busy}>
 {busy ? '提交中…' : '注册'}
 </Button>
 </DialogFooter>
 </DialogContent>
 </Dialog>
 );
}
