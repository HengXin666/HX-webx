import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  LogViewer,
  type LogLine,
} from '@hx/ui';
import type { LogResult, ServiceView } from '../types';

const POLL_MS = 3000;

/**
 * 日志弹窗 —— 面板托管服务的 stdout/stderr（落盘 data/logs/<name>.log）。
 *
 * 为什么不做「在线实时流」：日志进程在宿主侧（nsenter 起的），
 * 用轮询读 tail 已经够用，且不需要在服务端维护长连接与文件 watcher。
 * 服务端重启/进程停止不影响它：文件还在，就能看历史。
 *
 * 视觉层 2026-10-05 迁到 HX-UI：手写的 `.modal-mask` + `.log-modal` + `.log-view`
 * （一个 `<pre>` + 自己写 scrollTop 贴底 + 一个「跟随最新」复选框）整体换成 `LogViewer`
 * —— 它内建「粘底但不锁死」：用户往上翻看历史时不抢滚动位置，回到底部才继续跟随。
 * 原来那个复选框是同一套逻辑的手搓版，**挪进组件后就是多余开关**，因此删除；
 * 状态徽章走 `Badge`，元信息与底部按钮走 token 类名。查询与轮询逻辑一行未动。
 */

/** 问题提示条（原来是 `.form-error`，与 RegisterModal 同一套） */
const ERROR =
  'rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive';
/** 元信息小字（原来是 `.meta-item`） */
const META = 'text-[11.5px] text-muted-foreground';

export function LogModal({
  svc,
  onClose,
  onFetch,
}: {
  svc: ServiceView;
  onClose: () => void;
  onFetch: (name: string, tail?: number) => Promise<LogResult>;
}) {
  const [data, setData] = useState<LogResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await onFetch(svc.name, 400));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [onFetch, svc.name]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  const lineCount = data?.content ? data.content.split('\n').length : 0;

  /**
   * 原始文本 → `LogViewer` 的行数组。
   *
   * 刻意**不做级别推断**（不按关键词猜 error/warn）：服务日志里 "0 failed" 这类
   * 正常行是常态，猜错会让颜色替我们撒谎；而这里的行级别不参与任何判断，只影响配色。
   * 因此统一 `info` 并关掉过滤条 —— 保留的是「粘底但不锁死」这个真正需要的特性。
   */
  const logLines = useMemo<LogLine[]>(() => {
    const content = data?.content ?? '';
    // 空态判据与原实现一致：**trim 后**为空才算空（纯空白内容原来也走空态分支）
    if (!content.trim()) return [];
    return content.split('\n').map((message, i) => ({ id: String(i), level: 'info', message }));
  }, [data]);

  const emptyText = data?.exists
    ? '（日志为空）'
    : '（还没有日志 — 该服务可能从未被面板启动过）';

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[88vh] max-w-[min(900px,calc(100%_-_2rem))] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            日志 ·
            <span className="font-mono text-[13px] text-primary">{svc.name}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Badge variant={svc.run.state === 'running' ? 'success' : 'secondary'}>
            {svc.run.state === 'running' ? '运行中' : '已停止'}
          </Badge>
          {svc.run.pid !== null && <span className={META}>PID {svc.run.pid}</span>}
          <span className={META}>来源: {data?.logFile ?? svc.run.logFile ?? '—'}</span>
          {data && (
            <span className={META}>
              {(data.size / 1024).toFixed(1)} KB · {lineCount} 行
            </span>
          )}
          {data?.truncated && <span className="text-[11.5px] text-warning-fg">仅显示末尾部分</span>}
          <Button size="xs" variant="outline" className="ml-auto" onClick={() => void load()}>
            刷新
          </Button>
        </div>

        {error && <div className={ERROR}>{error}</div>}

        <LogViewer
          lines={logLines}
          height="52vh"
          showFilter={false}
          showTime={false}
          emptyText={emptyText}
        />

        <DialogFooter>
          <span className="mr-auto self-center text-[11.5px] text-muted-foreground">
            每 {POLL_MS / 1000}s 自动刷新 · 显示末尾 400 行
          </span>
          <Button variant="primary" onClick={onClose}>关闭</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
