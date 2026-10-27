import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { cn } from '@hx/ui';

/**
 * 提示条 —— 薄适配层: 保留本项目原有的 useToast 调用形状, 视觉走 HX-UI 的语义 token.
 *
 * 为什么保留这层而不是让十几处调用点改用库的 `toast.success(...)`:
 * 那会在同一个改动里同时改 "渲染" 与 "调用约定" 两件事, 而它们是两个独立的风险.
 * 库的 toast 是模块级 store (不需要 Provider), 但本项目需要按 id 提前关闭与
 * "同一条提示不重复堆叠" 这两条语义, 由这里的状态负责.
 *
 * 语义映射: info -> 中性 / success -> 绿 / warn -> 琥珀 / error -> 红.
 * 一律用语义 token 与 Tailwind 工具类, 不再依赖 styles.css 里的 .toast-*.
 */
export type ToastKind = 'success' | 'error' | 'info' | 'warn';

interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  detail?: string;
}

interface ToastCtx {
  push: (kind: ToastKind, title: string, detail?: string) => void;
  dismiss: (id: number) => void;
}

const Ctx = createContext<ToastCtx | null>(null);

const MAX_VISIBLE = 4;

const AUTO_DISMISS_MS = 5000;

const TONE: Record<ToastKind, string> = {
  info: 'border-border bg-card text-card-foreground',
  success: 'border-success/45 bg-success/10 text-success-fg',
  warn: 'border-warning/45 bg-warning/10 text-warning-fg',
  error: 'border-destructive/45 bg-destructive/10 text-destructive',
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idRef = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, title: string, detail?: string) => {
      const id = ++idRef.current;
      setToasts((prev) => [...prev.slice(-(MAX_VISIBLE - 1)), { id, kind, title, detail }]);
      window.setTimeout(() => dismiss(id), AUTO_DISMISS_MS);
    },
    [dismiss],
  );

  return (
    <Ctx.Provider value={{ push, dismiss }}>
      {children}
      <div
        className="pointer-events-none fixed bottom-5 right-5 z-[100] flex w-[340px] flex-col gap-2"
        role="status"
        aria-live="polite"
      >
        {toasts.map((t, i) => (
          <div
            key={t.id}
            onClick={() => dismiss(t.id)}
            className={cn(
              'pointer-events-auto cursor-pointer rounded-xl border px-3.5 py-2.5 shadow-lg backdrop-blur transition-opacity',
              TONE[t.kind],
            )}
            style={{ order: i }}
          >
            <div className="text-[12.5px] font-semibold">{t.title}</div>
            {t.detail && (
              <div className="mt-0.5 break-all text-[11.5px] text-muted-foreground">{t.detail}</div>
            )}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast(): ToastCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useToast 必须在 ToastProvider 内使用');
  return ctx;
}
