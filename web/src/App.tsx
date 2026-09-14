import { useMemo, useState } from 'react';
import { useServices } from './hooks/useServices';
import { useToast } from './hooks/useToast';
import { Header, ServiceCard } from './components/ServiceCard';
import { RegisterModal } from './components/RegisterModal';
import { PortCheckPanel } from './components/PortCheckPanel';
import { LogModal } from './components/LogModal';

/** 一段简短提示词：告诉 AI 「接入 HX-Webx」，具体细节让 AI 需要时再看完整文档 */
const AI_PROMPT = `【接入 HX-Webx 本地服务注册中心】
你启动本地服务后，请通过 HTTP API 把它注册到 HX-Webx，我就能在面板上看到/访问它。
关键点（细节见服务端 docs/AI-INTEGRATION.md，用到时再查）：
1. 启动服务【前】先查端口是否冲突：GET /api/ports/:port ，used=true 就换端口，别硬上。
2. 服务启动成功并确认可响应后，再注册：POST /api/services
   body 里带 name、port；建议带上 host、healthPath、description、source。
   若这个服务以后要反复起，请一并带上 workdir（项目绝对路径）与 startCommand（启动命令）——
   这样我在面板上就能直接「启动 / 停止 / 看日志」，不用再开终端。
3. 告诉我注册名，我能用 /proxy/<name>/ 直达你的服务，不用记端口。
4. 注册项配了 startCommand 的话，重启用 POST /api/services/<name>/start，
   停止用 POST /api/services/<name>/stop，看日志用 GET /api/services/<name>/logs?tail=200；
   不要自己另造一套启动逻辑。
5. 用完清理：想留着进程就 DELETE /api/services/:name 注销；
   不需要了/被卡死就 POST /api/services/:name/kill，signal=SIGKILL 彻底杀进程并移除注册。
注册前后都按需调用，遇到字段报错就按返回的 ok:false + error 修正。`;

export default function App() {
  const {
    services,
    info,
    loading,
    error,
    refresh,
    register,
    unregister,
    kill,
    start,
    stop,
    logs,
    queryPort,
  } = useServices();
  const toast = useToast();

  const [showRegister, setShowRegister] = useState(false);
  const [filter, setFilter] = useState('');
  const [showPortPanel, setShowPortPanel] = useState(false);
  /** 正在启动的服务名（按钮转圈用） */
  const [startingName, setStartingName] = useState<string | null>(null);
  /** 日志弹窗打开的服务名（存名字而不是对象，避免 3 秒轮询把弹窗数据打回旧值） */
  const [logName, setLogName] = useState<string | null>(null);

  const onlineCount = useMemo(() => services.filter((s) => s.online).length, [services]);
  const managedRunning = useMemo(() => services.filter((s) => s.run.state === 'running').length, [services]);
  const logSvc = useMemo(() => services.find((s) => s.name === logName) ?? null, [services, logName]);
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.description ?? '').toLowerCase().includes(q) ||
        String(s.port).includes(q),
    );
  }, [services, filter]);

  /** 复制文本到剪贴板; label 用于提示"复制了什么" */
  const copyText = async (text: string, label?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.push('success', label ? `已复制${label}` : '已复制', text);
    } catch {
      toast.push('error', '复制失败', '浏览器未授权剪贴板，请手动复制');
    }
  };

  const doRegister = async (req: Parameters<typeof register>[0]) => {
    const created = await register(req);
    toast.push('success', `已注册 ${created.name}`, `${created.protocol}://${created.host}:${created.port}`);
  };

  const doUnregister = async (name: string) => {
    try {
      await unregister(name);
      toast.push('info', `已移除 ${name}`, '进程仍在运行，只是从列表消失');
    } catch (e) {
      toast.push('error', '移除失败', (e as Error).message);
    }
  };

  const doTerminate = async (name: string) => {
    try {
      await kill(name, 'SIGTERM');
      toast.push('success', `已向 ${name} 发送 SIGTERM`, '按端口反查进程后优雅终止');
    } catch (e) {
      toast.push('error', '终止失败', (e as Error).message);
    }
  };

  const doKill = async (name: string) => {
    try {
      await kill(name, 'SIGKILL');
      toast.push('success', `已强制杀死 ${name}`, '进程已被 SIGKILL 终止并从列表移除');
    } catch (e) {
      toast.push('error', '杀死失败', (e as Error).message);
    }
  };

  /** ★ 面板启动：在 workdir 下跑 startCommand（用户 2026-09-14） */
  const doStart = async (name: string) => {
    setStartingName(name);
    try {
      const r = await start(name);
      if (r.online && !r.warning) {
        toast.push('success', `已启动 ${name}`, `PID ${r.pid} · 端口就绪耗时 ${r.readyMs ?? '?'}ms`);
      } else {
        toast.push('warn', `${name} 已启动但未就绪`, r.warning ?? '启动后端口未在宽限期内就绪');
      }
    } catch (e) {
      toast.push('error', `启动 ${name} 失败`, (e as Error).message);
    } finally {
      setStartingName(null);
    }
  };

  /** ★ 面板停止：只停面板自己启动的进程组，绝不按端口乱杀别人 */
  const doStop = async (name: string) => {
    try {
      const r = await stop(name, 'SIGTERM');
      toast.push(r.ok ? 'success' : 'warn', r.ok ? `已停止 ${name}` : `停止 ${name} 未完全成功`, r.message);
    } catch (e) {
      toast.push('error', '停止失败', (e as Error).message);
    }
  };

  const checkPort = async (port: number) => {
    const r = await queryPort(port);
    if (!r.used) return null;
    const parts: string[] = [];
    if (r.services.length > 0) parts.push(`已注册: ${r.services.map((s) => s.name).join(', ')}`);
    if (r.processes.length > 0) parts.push(`系统进程: ${r.processes.map((p) => `PID ${p.pid}`).join(', ')}`);
    return `⚠ 端口 ${port} 已被占用（${parts.join('；')}）`;
  };

  return (
    <div className="app">
      <Header count={services.length} onlineCount={onlineCount} infoUptime={info?.uptimeSec} />

      <main className="main">
        <div className="toolbar">
          <div className="toolbar-left">
            <div className="search-box">
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="按名称 / 端口 / 描述搜索…"
                spellCheck={false}
              />
            </div>
            <button
              className={`btn btn-outline ${showPortPanel ? 'btn-active' : ''}`}
              onClick={() => setShowPortPanel((v) => !v)}
            >
              端口查询
            </button>
            <button
              className="btn btn-outline"
              title="复制一段给 AI 的接入提示词"
              onClick={() => void copyText(AI_PROMPT)}
            >
              AI 提示词
            </button>
            {managedRunning > 0 && (
              <span className="toolbar-hint" title="由面板启动且当前在运行的服务数">
                面板托管运行中: {managedRunning}
              </span>
            )}
            {info && info.launchEnabled === false && (
              <span className="toolbar-hint toolbar-hint-warn" title="KILL_ENABLED=false 时启动/停止一并禁用">
                启动/停止已禁用（KILL_ENABLED=false）
              </span>
            )}
            {info && info.execMode === 'unavailable' && (
              <span className="toolbar-hint toolbar-hint-warn" title={info.execReason}>
                无法启动(环境不支持)
              </span>
            )}
          </div>
          <button className="btn btn-primary btn-lg" onClick={() => setShowRegister(true)}>
            注册服务
          </button>
        </div>

        {showPortPanel && (
          <PortCheckPanel
            onQuery={async (port) => {
              const r = await queryPort(port);
              return r;
            }}
          />
        )}

        {loading && services.length === 0 && (
          <div className="empty-state">加载中…</div>
        )}

        {!loading && error && services.length === 0 && (
          <div className="empty-state">
            <div className="empty-title">无法连接 HX-Webx 服务端</div>
            <div className="empty-sub">{error}</div>
            <button className="btn btn-primary" onClick={() => void refresh()}>重试</button>
          </div>
        )}

        {!loading && !error && filtered.length === 0 && (
          <div className="empty-state">
            <div className="empty-title">{services.length === 0 ? '还没有注册任何服务' : '没有匹配的服务'}</div>
            <div className="empty-sub">
              {services.length === 0
                ? '点击右上角「注册服务」，或让 AI 通过 API 注册后自动出现在这里'
                : '换个关键词试试'}
            </div>
            {services.length === 0 && (
              <button className="btn btn-primary" onClick={() => setShowRegister(true)}>注册第一个服务</button>
            )}
          </div>
        )}

        <div className="card-grid">
          {filtered.map((svc) => {
            const proxyUrl = `${window.location.origin}/proxy/${encodeURIComponent(svc.name)}/`;
            return (
              <ServiceCard
                key={svc.name}
                svc={svc}
                proxyUrl={proxyUrl}
                starting={startingName === svc.name}
                onOpen={() => window.open(proxyUrl, '_blank', 'noopener')}
                onCopy={() => void copyText(proxyUrl)}
                onCopyText={(text, label) => void copyText(text, label)}
                onUnregister={() => void doUnregister(svc.name)}
                onTerminate={() => void doTerminate(svc.name)}
                onKill={() => void doKill(svc.name)}
                onStart={() => void doStart(svc.name)}
                onStop={() => void doStop(svc.name)}
                onOpenLogs={() => setLogName(svc.name)}
              />
            );
          })}
        </div>
      </main>

      <footer className="app-footer">
        <span>HX-Webx v{info?.version ?? '0.2.0'} · 数据目录见服务端日志</span>
        <span title={info?.execDetail}>启动通道: {info?.execMode ?? '—'}</span>
        <a href="/api/info" target="_blank" rel="noreferrer">API 状态</a>
        <a href={`${window.location.origin}/api/services`} target="_blank" rel="noreferrer">服务列表 JSON</a>
      </footer>

      <RegisterModal
        open={showRegister}
        onClose={() => setShowRegister(false)}
        onSubmit={doRegister}
        onCheckPort={checkPort}
      />

      {logSvc && <LogModal svc={logSvc} onClose={() => setLogName(null)} onFetch={logs} />}
    </div>
  );
}
