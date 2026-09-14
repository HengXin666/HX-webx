import { useState } from 'react';
import type { RegisterRequest } from '../types';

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
      setPortInfo('⚠ 请输入有效端口');
      return;
    }
    setChecking(true);
    setPortInfo(null);
    try {
      const msg = await onCheckPort(port);
      setPortInfo(msg ?? `✓ 端口 ${port} 空闲，可以注册`);
    } catch (err) {
      setPortInfo(`⚠ 查询失败: ${(err as Error).message}`);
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
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>注册新服务</h2>
          <button className="btn btn-ghost" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span className="field-label">注册名 *</span>
            <input
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="例如: my-blog"
              spellCheck={false}
            />
            <span className="field-hint">唯一标识，AI 或浏览器通过它访问你的服务（同时是日志文件名）</span>
          </label>

          <div className="field-row">
            <label className="field">
              <span className="field-label">端口 *</span>
              <input
                value={form.port}
                onChange={(e) => set('port', e.target.value.replace(/\D/g, ''))}
                placeholder="8080"
                inputMode="numeric"
              />
            </label>
            <label className="field">
              <span className="field-label">主机</span>
              <input
                value={form.host}
                onChange={(e) => set('host', e.target.value)}
                placeholder="127.0.0.1"
                spellCheck={false}
              />
            </label>
            <label className="field field-protocol">
              <span className="field-label">协议</span>
              <select value={form.protocol} onChange={(e) => set('protocol', e.target.value)}>
                <option value="http">http</option>
                <option value="https">https</option>
              </select>
            </label>
          </div>

          <div className="field-row">
            <button className="btn btn-sm btn-outline" onClick={checkPort} disabled={checking}>
              {checking ? '查询中…' : '检查端口占用'}
            </button>
            {portInfo && <span className={`port-info ${portInfo.startsWith('✓') ? 'port-info-ok' : ''}`}>{portInfo}</span>}
          </div>

          <label className="field">
            <span className="field-label">根路径（可选）</span>
            <input
              value={form.path}
              onChange={(e) => set('path', e.target.value)}
              placeholder="/api （服务挂在子路径时填写）"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span className="field-label">健康检查路径（可选）</span>
            <input
              value={form.healthPath}
              onChange={(e) => set('healthPath', e.target.value)}
              placeholder="/healthz （默认 /）"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span className="field-label">描述（可选）</span>
            <input
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              placeholder="这个服务是干什么的…"
            />
          </label>

          {/* ★ 项目路径 + 启动命令 (用户 2026-09-13):
              填了之后卡片上会出现「VSCode 打开 / 复制路径 / 复制启动命令」。 */}
          <label className="field">
            <span className="field-label">项目路径（可选，绝对路径）</span>
            <input
              value={form.workdir}
              onChange={(e) => set('workdir', e.target.value)}
              placeholder="/home/hx/code/my-project"
              spellCheck={false}
            />
            <span className="field-hint">填了就能在卡片上用 VSCode 一键打开、复制路径，并作为「启动」的工作目录</span>
          </label>
          <label className="field">
            <span className="field-label">启动命令（可选，配了就能在面板一键启动）</span>
            <input
              value={form.startCommand}
              onChange={(e) => set('startCommand', e.target.value)}
              placeholder="./run.sh start"
              spellCheck={false}
            />
            <span className="field-hint">
              在「项目路径」下用 bash -lc 执行；可复制，也可以直接在卡片上点「启动」
            </span>
          </label>
          <label className="field">
            <span className="field-label">图标地址（可选，留空自动发现）</span>
            <input
              value={form.icon}
              onChange={(e) => set('icon', e.target.value)}
              placeholder="留空则自动读取该服务的 favicon"
              spellCheck={false}
            />
            <span className="field-hint">
              服务端先找 PWA manifest、再找 favicon.ico；只有想覆盖时才填（绝对 URL 或相对本服务的路径）
            </span>
          </label>
          <label className="field">
            <span className="field-label">TTL 毫秒（可选，0 = 长期有效）</span>
            <input
              value={form.ttlMs}
              onChange={(e) => set('ttlMs', e.target.value.replace(/\D/g, ''))}
              placeholder="例如 3600000 = 1 小时后自动下线"
              inputMode="numeric"
            />
          </label>

          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? '提交中…' : '注册'}
          </button>
        </div>
      </div>
    </div>
  );
}
