import { useMemo, useState, type ReactNode } from 'react';
import { Badge, Button, Card, CardContent, CardFooter, cn, type BadgeProps } from '@hx/ui';
import type { ServiceView } from '../types';
import { ServiceIconWithStatus } from './ServiceIcon';
import { RespawnBadge, respawnNeedsAttention } from './RespawnBadge';

/**
 * 服务卡片 —— 一个已注册服务的一屏全貌。
 *
 * 视觉层 2026-10-05 迁到 HX-UI：外壳走 `Card`/`CardContent`/`CardFooter`，
 * 状态点由手写 `dot`/`dot-pulse` keyframes 改为 Tailwind 工具类 + `animate-ping`，
 * 徽章统一走库里的 `Badge`。原 `card`/`card-head`/`btn btn-ghost`/`endpoint`/
 * `endpoint-url`/`badge-*`/`meta-item`/`devinfo` 等自定义 class 全部删除；
 * 「打开 / 代理」两个动作与直连 / 代理两行地址（各带复制）行为一个没动。
 *
 * 悬停提示统一用原生 `title`（与已迁移的 OverviewTab / OpsTab 同一风格），
 * 没有引入 `TooltipHint`：库内没有任何使用先例，而 `TooltipTrigger asChild`
 * 与 `Button` 的类型兼容性未经实测，不该为一次纯视觉迁移赌一个没验证过的接法。
 */

interface StatusDotProps {
 online: boolean;
 failCount: number;
}

/**
 * 状态点：在线 / 最近检查失败 / 离线。
 *
 * `dot-pulse` 原来是手写 keyframes 的扩散环；迁到 Tailwind 后由 `animate-ping`
 * 承担同一视觉（静止实心点 + 一圈向外扩散并淡出的环）。环用 `border-current`
 * 吃父元素文字色，所以三种态各给一次文字色即可。
 */
export function StatusDot({ online, failCount }: StatusDotProps) {
 const tone = online
 ? 'bg-emerald-500 text-emerald-500'
 : failCount > 0
 ? 'bg-amber-500 text-amber-500'
 : 'bg-muted-foreground/60 text-muted-foreground/60';
 return (
 <span className="relative inline-block size-2.5 shrink-0" aria-hidden="true">
 <span className={cn('absolute inset-0 rounded-full', tone)} />
 <span className={cn('absolute -inset-0.5 animate-ping rounded-full border border-current', tone)} />
 </span>
 );
}

function fmtTime(ms: number): string {
 if (!ms) return '—';
 const d = new Date(ms);
 return d.toLocaleString('zh-CN', { hour12: false });
}

function fmtUptime(sec: number): string {
 const s = Math.max(0, Math.floor(sec));
 const h = Math.floor(s / 3600);
 const m = Math.floor((s % 3600) / 60);
 const secs = s % 60;
 if (h > 0) return `${h}h ${m}m`;
 if (m > 0) return `${m}m ${secs}s`;
 return `${secs}s`;
}

interface StatProps {
 label: string;
 value: ReactNode;
}

/**
 * 页头的一个数字。
 *
 * 这里**没有**用库的 `StatCard`：那一档是"大数字 + 卡片底"的仪表格，页头要的是
 * 紧凑的"小标签 + 数字"。所以按库自己的原语手拼（`rounded-xl border-border/50
 * bg-card/40`），边界写法与 `Card` 同源，而不是回退到旧设计语言。
 */
function Stat({ label, value }: StatProps) {
 return (
 <div className="min-w-[86px] rounded-xl border border-border/50 bg-card/40 px-4 py-2 text-center backdrop-blur-sm">
 <div className="text-xl font-bold tabular-nums text-foreground">{value}</div>
 <div className="mt-px text-[11px] text-muted-foreground">{label}</div>
 </div>
 );
}

/**
 * 页头。2026-10-05 侧栏（`Shell`）上线后，本组件在 `App.tsx` 里已不再被引用；
 * 保留导出是因为它仍承载"已注册 / 在线 / 服务组 / 自启 / 运行时长"这五项汇总，
 * 删掉等于把唯一一处五数同屏的能力丢掉。
 */
export function Header({
 count,
 onlineCount,
 groupCount,
 autostartCount,
 infoUptime,
}: {
 count: number;
 onlineCount: number;
 /** 已配置的服务组数量（0 时不显示，避免多一个恒为 0 的指标） */
 groupCount?: number;
 /** 已开启开机自启的组数（0 时不显示） */
 autostartCount?: number;
 infoUptime?: number;
}) {
 return (
 <header className="flex flex-wrap items-center justify-between gap-6 px-1 pt-2 pb-6">
 <div className="flex items-center gap-3.5">
 <div
 className="grid size-11 place-items-center rounded-[13px] bg-gradient-to-br from-primary to-primary/40 shadow-[0_6px_20px_rgba(59,130,246,0.35)]"
 aria-hidden="true"
 >
 <span className="size-4 rounded-full bg-[radial-gradient(circle_at_32%_30%,#fff,rgba(255,255,255,0.65))]" />
 </div>
 <div>
 <h1 className="m-0 text-[22px] font-bold tracking-[0.2px] text-foreground">HX-Webx</h1>
 <p className="mt-0.5 text-[12.5px] text-muted-foreground">本地服务发现中心 · 一键注册 / 启动 / 代理 / 终止</p>
 </div>
 </div>
 <div className="flex gap-2.5">
 <Stat label="已注册服务" value={count} />
 <Stat label="在线" value={onlineCount} />
 {groupCount !== undefined && groupCount > 0 && <Stat label="服务组" value={groupCount} />}
 {autostartCount !== undefined && autostartCount > 0 && <Stat label="开机自启" value={autostartCount} />}
 <Stat label="运行时长" value={infoUptime !== undefined ? fmtUptime(infoUptime) : '—'} />
 </div>
 </header>
 );
}

const SOURCE_LABEL: Record<ServiceView['source'], string> = {
 ai: 'AI',
 manual: '手动',
 cli: 'CLI',
};

/**
 * 来源徽章的三档映射。
 *
 * 原来靠 `.badge-ai` / `.badge-manual` / `.badge-cli` 三组手写配色区分"谁注册的"。
 * 现在落到库 `Badge` 的既有语义档上（default=primary 叠色 / secondary=accent 叠色 /
 * success=emerald），**不引入第四种语义原色** —— 这是库自己的色彩白名单约定。
 */
const SOURCE_VARIANT: Record<ServiceView['source'], BadgeProps['variant']> = {
 ai: 'default',
 manual: 'secondary',
 cli: 'success',
};

/** 面板托管运行态的徽章文案（用户 2026-09-14 新增「启动」时一并引入） */
function runBadge(run: ServiceView['run']): { variant: BadgeProps['variant']; text: string } | null {
 switch (run.state) {
 case 'running':
 return {
 variant: 'success',
 text: run.daemonized ? '运行中(守护)' : `运行中${run.pid ? ` #${run.pid}` : ''}`,
 };
 case 'failed':
 return { variant: 'destructive', text: '已退出' };
 case 'stopped':
 return { variant: 'secondary', text: '已停止' };
 default:
 return null; // unmanaged：没托管过就不贴徽章，避免误导
 }
}

export function ServiceCard({
 svc,
 proxyUrl,
 onOpen,
 onOpenProxy,
 onUnregister,
 onTerminate,
 onKill,
 onStart,
 onStop,
 onOpenLogs,
 onCopyText,
 starting,
 onToggleWatchdog,
}: {
 svc: ServiceView;
 proxyUrl: string;
 /**
 * 主入口：打开**直连**地址 (协议://host:port/path/)，由本卡片算出并回传，
 * 保证"地址怎么拼"只有一处判据（见 file 头部 note 引用）。
 */
 onOpen: (url: string) => void;
 /** 次入口：经面板 `/proxy/<name>/` 打开（子路径适配场景，如 Vite dev server）。 */
 onOpenProxy: (url: string) => void;
 onUnregister: () => void;
 onTerminate: () => void;
 onKill: () => void;
 /** 面板启动（用户 2026-09-14） */
 onStart: () => void;
 /** 面板停止（只停面板启动的进程组） */
 onStop: () => void;
 onOpenLogs: () => void;
 /** 复制任意文本 (路径 / 启动命令) */
 onCopyText: (text: string, label: string) => void;
 starting: boolean;
 /**
 * 开关崩溃看护。为 undefined 表示这个服务没有托管记录（手起的）——
 * 那种情况下**不渲染开关**，而不是渲染一个点了没用的按钮：
 * 看护的边界是"只碰面板启动过的服务"，界面上必须能看出这条边界。
 */
 onToggleWatchdog?: (enabled: boolean) => void;
}) {
 const [confirm, setConfirm] = useState<'none' | 'terminate' | 'kill' | 'unregister' | 'stop'>('none');
 const [showLog, setShowLog] = useState(false);

 const basePath = svc.path && svc.path !== '/' ? svc.path : '';
 // 直连地址的 host 要做一次归一: 回环地址一律写成 `localhost`。
 // 决策与实测见 .agents/notes/implemented/bug-fix/2026-10-05-open-must-target-direct-url.md
 //
 // 为什么不能直接用注册项里的 host (用户 2026-10-05 实测):
 // 注册项习惯写 `127.0.0.1`, 但 Vite dev server 默认只监听 `[::1]`,
 // 于是拼出来的 `http://127.0.0.1:28218/` 连不上 (000), 而
 // `http://localhost:28218/` 通 (200)。用户点「打开」拿不到页面,
 // 会误判成"面板的代理映射坏了"。
 // `localhost` 让浏览器自己按两栈回退, 所以它对"只监听 v4"与"只监听 v6"都对;
 // 顺带避免 `::1` 拼出 `http://::1:28218/` 这种非法 URL (IPv6 要加方括号)。
 const isLoopback =
 svc.host === '127.0.0.1' || svc.host === 'localhost' ||
 svc.host === '::1' || svc.host === '[::1]';
 const directHost = isLoopback ? 'localhost' : svc.host;
 const direct = `${svc.protocol}://${directHost}:${svc.port}${basePath}/`;
 const run = svc.run;
 const badge = runBadge(run);

 const meta = useMemo(() => {
 const m = [
 `健康: ${svc.online ? '在线' : svc.failCount > 0 ? `失败×${svc.failCount}` : '未知'}`,
 `来源: ${SOURCE_LABEL[svc.source]}`,
 `TTL: ${svc.ttlMs > 0 ? fmtTime(svc.updatedAt + svc.ttlMs) : '长期'}`,
 `注册于: ${fmtTime(svc.createdAt)}`,
 ];
 if (run.state === 'running' && run.uptimeSec !== null) m.push(`已运行: ${fmtUptime(run.uptimeSec)}`);
 if (run.note) m.push(run.note);
 if (svc.healthPath) m.push(`健康检查: ${svc.healthPath}`);
 return m;
 }, [svc, run]);

 const confirmBtn = (
 <div className="flex w-full flex-wrap items-center justify-end gap-2">
 {confirm === 'terminate' && (
 <>
 <span className="mr-auto text-xs text-amber-400">优雅终止 (SIGTERM)？</span>
 <Button size="sm" variant="outline" className="border-amber-500/35 text-amber-400" onClick={onTerminate}>
 确认终止
 </Button>
 </>
 )}
 {confirm === 'stop' && (
 <>
 <span className="mr-auto text-xs text-amber-400">停止面板启动的进程组？</span>
 <Button size="sm" variant="outline" className="border-amber-500/35 text-amber-400" onClick={onStop}>
 确认停止
 </Button>
 </>
 )}
 {confirm === 'kill' && (
 <>
 {/* 2026-10-05：把"注册项也没了"写进确认行 —— 这是不可撤销的那一步，
 而"进程被杀"用户本来就预期到了。 */}
 <span className="mr-auto text-xs text-amber-400">强制杀死 (SIGKILL) 并移除注册？</span>
 <Button size="sm" variant="destructive" onClick={onKill}>
 确认杀死
 </Button>
 </>
 )}
 {confirm === 'unregister' && (
 <>
 <span className="mr-auto text-xs text-amber-400">仅从列表移除（不杀进程）？</span>
 <Button size="sm" variant="outline" className="border-amber-500/35 text-amber-400" onClick={onUnregister}>
 确认移除
 </Button>
 </>
 )}
 <Button size="sm" variant="ghost" onClick={() => setConfirm('none')}>
 取消
 </Button>
 </div>
 );

 // 离线降透明度、需要人管时描红边 —— 原来靠 `card-offline`/`card-alert` 两个 class，
 // 现在用工具类表达。hover 只换边框色 + ≤2px 位移，保持库"普通卡片零阴影"的约定。
 const alert = respawnNeedsAttention(run.respawn);

 return (
 <Card
 variant="solid"
 className={cn(
 'flex flex-col gap-3 p-4 transition-all',
 'hover:-translate-y-0.5 hover:border-border/80',
 !svc.online && 'opacity-70',
 alert && 'border-destructive/45 ring-1 ring-destructive/15',
 )}
 >
 <div className="flex items-start justify-between gap-2.5">
 <div className="flex min-w-0 flex-wrap items-center gap-2">
 {/* 图标 + 右下角状态点：一眼看清"这是谁、在不在"（用户 2026-09-14） */}
 <ServiceIconWithStatus svc={svc} />
 <h3
 className="min-w-0 truncate font-mono text-[15.5px] font-bold tracking-[0.1px] text-foreground"
 title={svc.name}
 >
 {svc.name}
 </h3>
 <Badge variant={SOURCE_VARIANT[svc.source]}>{SOURCE_LABEL[svc.source]}</Badge>
 {badge && (
 <Badge variant={badge.variant} title={run.note || undefined}>{badge.text}</Badge>
 )}
 {/* 崩溃看护：崩了会不会被自动拉起来（用户 2026-10-04） */}
 <RespawnBadge state={run.respawn} />
 {/* 基建级：这台的看护永不放弃 —— 让人一眼看出"它躺着我也会一直拉"（2026-10-05） */}
 {svc.critical && (
 <Badge variant="default" title="基建级服务：连崩也不会自动停用看护，改为退避重试直到回来">
 基建
 </Badge>
 )}
 {svc.ttlMs > 0 && <Badge variant="warning">TTL</Badge>}
 {/* 所属服务组（派生字段）：一眼看出这个服务是哪个项目的一部分 */}
 {(svc.groups ?? []).map((g) => (
 <Badge key={g} variant="default" title={`属于服务组 ${g}`}>
 {g}
 </Badge>
 ))}
 </div>
 <div className="flex shrink-0 gap-1.5">
 {/* 「打开」= 直连地址 (用户 2026-10-05: 默认就该打开服务自己的 URL,
 而不是面板替它做的 /proxy/ 映射 —— 映射只是拿不到直连时的兜底)。
 卡片头只放两个**动作**(打开 / 代理); 复制下沉到下面两个地址行,
 每个地址各带一个 —— 否则同一地址会有两处复制入口。 */}
 <Button size="sm" variant="ghost" title={`打开直连地址 ${direct}`} onClick={() => onOpen(direct)}>
 打开
 </Button>
 <Button size="sm" variant="ghost" title={`经面板代理打开 ${proxyUrl}`} onClick={() => onOpenProxy(proxyUrl)}>
 代理
 </Button>
 </div>
 </div>

 <CardContent className="flex flex-col gap-3 p-0">
 {svc.description && <p className="m-0 text-[12.5px] text-muted-foreground">{svc.description}</p>}

 {/* 两行地址（直连 / 代理），每行各带一个复制入口 —— 行为与迁移前一致 */}
 <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/60 px-3 py-2.5">
 <div className="flex min-w-0 items-center gap-2">
 <span className="w-[26px] shrink-0 text-[10.5px] font-semibold text-muted-foreground/80">直连</span>
 <code className="min-w-0 flex-1 truncate text-xs text-primary" title={direct}>{direct}</code>
 <Button size="xs" variant="ghost" title="复制直连地址"
 onClick={() => onCopyText(direct, '直连地址')}>复制</Button>
 </div>
 <div className="flex min-w-0 items-center gap-2">
 <span className="w-[26px] shrink-0 text-[10.5px] font-semibold text-muted-foreground/80">代理</span>
 <code className="min-w-0 flex-1 truncate text-xs text-primary" title={proxyUrl}>{proxyUrl}</code>
 <Button size="xs" variant="ghost" title="复制代理地址"
 onClick={() => onCopyText(proxyUrl, '代理地址')}>复制</Button>
 </div>
 </div>

 {/* 项目路径 + 启动命令 (用户 2026-09-13): 一键 VSCode 打开 / 复制
 用户 2026-09-14: 现在还能直接在面板「启动」，不用切终端 */}
 {(svc.workdir || svc.startCommand) && (
 <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-foreground/[0.02] px-2.5 py-2">
 {svc.workdir && (
 <div className="flex min-w-0 items-center gap-1.5">
 <span className="w-[26px] shrink-0 text-[10.5px] font-semibold text-muted-foreground/80">路径</span>
 <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground/70 select-all" title={svc.workdir}>
 {svc.workdir}
 </code>
 <Button
 size="xs"
 variant="primary"
 title="用 VSCode 打开该目录"
 onClick={() => window.open(`vscode://file${svc.workdir}`, '_blank')}
 >VSCode</Button>
 <Button size="xs" variant="ghost" title="复制绝对路径"
 onClick={() => onCopyText(svc.workdir as string, '路径')}>复制</Button>
 </div>
 )}
 {svc.startCommand && (
 <div className="flex min-w-0 items-center gap-1.5">
 <span className="w-[26px] shrink-0 text-[10.5px] font-semibold text-muted-foreground/80">启动</span>
 <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground/70 select-all" title={svc.startCommand}>
 {svc.startCommand}
 </code>
 <Button size="xs" variant="ghost" title="复制启动命令"
 onClick={() => onCopyText(svc.startCommand as string, '启动命令')}>复制</Button>
 {(svc.workdir || svc.startCommand) && (
 <Button size="xs" variant="ghost" title="复制「cd 到目录并启动」的完整命令"
 onClick={() => onCopyText(
 `cd ${svc.workdir ?? '.'} && ${svc.startCommand}`, '完整命令')}>复制完整</Button>
 )}
 </div>
 )}
 </div>
 )}

 <div className="flex flex-wrap gap-x-3.5 gap-y-1">
 {meta.map((m, i) => (
 <span key={i} className="text-[11px] text-muted-foreground/80">{m}</span>
 ))}
 </div>

 {/* 启动失败/已退出时，直接把日志尾巴摊开，省得再点一次日志按钮 */}
 {run.state === 'failed' && run.recentLog.trim() && (
 <div className="flex flex-col gap-1.5">
 <div>
 <Button size="xs" variant="ghost" onClick={() => setShowLog((v) => !v)}>
 {showLog ? '收起日志' : '查看退出日志'}
 </Button>
 </div>
 {showLog && (
 <pre className="m-0 max-h-[180px] overflow-auto rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 font-mono text-[11.5px] leading-normal break-all whitespace-pre-wrap text-muted-foreground">
 {run.recentLog.trim()}
 </pre>
 )}
 </div>
 )}
 </CardContent>

 <CardFooter className="mt-auto flex-wrap justify-between gap-2 border-t border-dashed border-border/60 px-0 pt-2 pb-0">
 {confirm !== 'none' ? (
 confirmBtn
 ) : (
 <>
 <div className="mr-auto flex flex-wrap gap-2">
 <Button
 size="sm"
 variant="primary"
 title={run.canStart ? '在项目路径下执行启动命令' : run.startBlockedReason}
 disabled={!run.canStart || starting}
 onClick={onStart}
 >
 {starting ? '启动中…' : '启动'}
 </Button>
 <Button
 size="sm"
 variant="outline"
 title={run.canStop ? '停止面板启动的进程组' : run.stopBlockedReason}
 disabled={!run.canStop}
 onClick={() => setConfirm('stop')}
 >停止</Button>
 <Button size="sm" variant="outline" onClick={onOpenLogs} title="查看该服务的日志">日志</Button>
 {/* 看护开关：只对面板托管过的服务出现（没托管就没有"自动拉起"可言） */}
 {onToggleWatchdog && run.respawn && (
 <Button
 size="sm"
 variant={run.respawn.enabled ? 'outline' : 'ghost'}
 title={
 run.respawn.enabled
 ? '看护已开：异常退出会自动重启，1 分钟内连崩 3 次则熔断'
 : '看护已关：崩溃不会被自动拉起'
 }
 onClick={() => onToggleWatchdog(!run.respawn!.enabled)}
 >
 {run.respawn.enabled ? '看护开' : '看护关'}
 </Button>
 )}
 </div>
 <div className="flex flex-wrap gap-2">
 <Button size="sm" variant="outline" onClick={() => setConfirm('unregister')}>移除</Button>
 <Button size="sm" variant="outline" onClick={() => setConfirm('terminate')}>终止</Button>
 <Button
 size="sm"
 variant="ghost"
 className="border border-destructive/35 text-destructive hover:bg-destructive/10"
 onClick={() => setConfirm('kill')}
 >杀死</Button>
 </div>
 </>
 )}
 </CardFooter>
 </Card>
 );
}
