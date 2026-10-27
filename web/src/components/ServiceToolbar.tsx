import { Button, Input } from '@hx/ui';
import type { ServerInfo } from '../types';

/**
 * 服务语境工具栏 —— 搜索框 / 端口查询 / 新建服务组 / AI 提示词 / 注册服务.
 *
 * 只在看服务的三屏 (总览 / 分组 / 全部服务) 出现. 那几个都是动作式入口,
 * 摆在提醒页或运维页上会让那一屏看起来像 "服务管理页多了一块",
 * 而那两屏跟服务管理没有关系 (截图实证, 2026-10-05).
 *
 * 从 App.tsx 抽出来的判据: 它是一整条上下文工具栏, 与页面主体并列而非嵌套,
 * 留在 App 里时那六十行 JSX 把 页面归属 与 工具栏归属 混在一起.
 *
 * 三处条件显隐都原样保留, 每处都有一个具体的死角:
 *  - 搜索框只在有列表的屏出现 (总览是汇总页, 过滤它只会让人以为东西消失了);
 *  - 新建服务组只要 有服务 就出现 —— 只在有组时显示会形成死角: 一个组都没有时,
 *    分组视图和占位卡都还没出现, 用户就没有任何地方能创建第一个组;
 *  - 两条黄色提示说的是 能力被环境关掉了, 静默隐藏会让人以为功能坏了.
 */
export function ServiceToolbar({
  searchable,
  filter,
  onFilter,
  showPortPanel,
  onTogglePortPanel,
  canCreateGroup,
  onCreateGroup,
  onCopyAiPrompt,
  managedRunning,
  info,
  onRegister,
}: {
  searchable: boolean;
  filter: string;
  onFilter: (next: string) => void;
  showPortPanel: boolean;
  onTogglePortPanel: () => void;
  canCreateGroup: boolean;
  onCreateGroup: () => void;
  onCopyAiPrompt: () => void;
  managedRunning: number;
  info: ServerInfo | null;
  onRegister: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border/40 px-4 py-2.5">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {searchable && (
          <Input
            value={filter}
            onChange={(e) => onFilter(e.target.value)}
            placeholder="按名称 / 端口 / 描述搜索…"
            spellCheck={false}
            className="h-8 w-56"
          />
        )}
        <Button
          variant={showPortPanel ? 'secondary' : 'outline'}
          size="sm"
          onClick={onTogglePortPanel}
        >
          端口查询
        </Button>
        {canCreateGroup && (
          <Button
            variant="outline"
            size="sm"
            onClick={onCreateGroup}
            title="把几个服务编成一组, 一键一起起停"
          >
            新建服务组
          </Button>
        )}
        <Button variant="outline" size="sm" title="复制一段给 AI 的接入提示词" onClick={onCopyAiPrompt}>
          AI 提示词
        </Button>
        {managedRunning > 0 && (
          <span className="text-xs text-muted-foreground" title="由面板启动且当前在运行的服务数">
            面板托管运行中: {managedRunning}
          </span>
        )}
        {info && info.launchEnabled === false && (
          <span className="text-xs text-warning-fg" title="KILL_ENABLED=false 时启动/停止一并禁用">
            启动/停止已禁用 (KILL_ENABLED=false)
          </span>
        )}
        {info && info.execMode === 'unavailable' && (
          <span className="text-xs text-warning-fg" title={info.execReason}>
            无法启动 (环境不支持)
          </span>
        )}
      </div>
      <Button variant="primary" onClick={onRegister}>
        注册服务
      </Button>
    </div>
  );
}

/** 工具栏在哪里出现 —— 判据只有这一处, 调用方不要另抄一遍条件 */
export function toolbarVisible(tab: string): boolean {
  return tab === 'overview' || tab === 'groups' || tab === 'all';
}
