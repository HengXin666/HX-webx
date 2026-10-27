import { useCallback, useState } from 'react';
import { useToast } from './useToast';
import type { UseServicesResult } from './useServices';
import { summarizeGroupAction } from '../components/ServicesTab';

/**
 * 面板上所有「点了会做事」的动作 —— 从 `App.tsx` 抽出的一个 hook。
 *
 * 抽出来的判据：`App.tsx` 应该只剩**布局与状态归属**。这些动作有共同的形状
 * （调 API → 按结果推 toast → 失败原样透出服务端的错误信息），
 * 混在 JSX 里时页面文件会被 150 行"动作定义"占掉一半，而它们与渲染无关。
 *
 * 三条贯穿全部动作的约定：
 * 1. **失败信息原样透出**。服务端已经把"为什么不行"写清楚了
 *    （端口占用 / 未配命令 / 不是面板启动的…），前端不再改写或兜底成"失败了"。
 * 2. **启动失败带多行日志尾巴**，原样展示（`ServiceError` 的 message 里就是日志），
 *    压缩成一行会让用户失去唯一的线索。
 * 3. **整组动作给一条汇总 + 逐条详情**，而不是每个成员弹一条 toast。
 */
export function useServiceActions(api: UseServicesResult) {
  const toast = useToast();
  /** 正在启动的服务名（按钮转圈用） */
  const [startingName, setStartingName] = useState<string | null>(null);
  /** 正在整组启停的组名 */
  const [groupBusy, setGroupBusy] = useState<string | null>(null);
  /** 正在保存自启开关的组名 */
  const [autoBusy, setAutoBusy] = useState<string | null>(null);
  const [autostartRunning, setAutostartRunning] = useState(false);

  /** 复制文本到剪贴板；label 用于提示"复制了什么" */
  const copyText = useCallback(
    async (text: string, label?: string) => {
      try {
        await navigator.clipboard.writeText(text);
        toast.push('success', label ? `已复制${label}` : '已复制', text);
      } catch {
        toast.push('error', '复制失败', '浏览器未授权剪贴板，请手动复制');
      }
    },
    [toast],
  );

  const doRegister = useCallback(
    async (req: Parameters<typeof api.register>[0]) => {
      const created = await api.register(req);
      toast.push('success', `已注册 ${created.name}`, `${created.protocol}://${created.host}:${created.port}`);
    },
    [api, toast],
  );

  /**
   * 编辑注册项（用户 2026-10-11：「服务页面无法编辑服务」）。
   *
   * 与 doRegister 分成两个动作而不是合成一个：注册是"新建一项"，
   * 编辑是"改已有的一项"，两者失败后的处置完全不同（编辑失败时用户手上的
   * 那项还在、只需重试；注册失败则什么都没建）。提示语也必须能区分。
   */
  const doUpdate = useCallback(
    async (name: string, req: Parameters<typeof api.update>[1]) => {
      const saved = await api.update(name, req);
      toast.push(
        'success',
        `已保存 ${saved.name}`,
        `${saved.protocol}://${saved.host}:${saved.port}${saved.healthPath ?? ''} · 进程未受影响`,
      );
    },
    [api, toast],
  );

  const doUnregister = useCallback(
    async (name: string) => {
      try {
        await api.unregister(name);
        toast.push('info', `已移除 ${name}`, '进程仍在运行，只是从列表消失');
      } catch (e) {
        toast.push('error', '移除失败', (e as Error).message);
      }
    },
    [api, toast],
  );

  const doTerminate = useCallback(
    async (name: string) => {
      try {
        await api.kill(name, 'SIGTERM');
        toast.push('success', `已向 ${name} 发送 SIGTERM`, '按端口反查进程后优雅终止');
      } catch (e) {
        toast.push('error', '终止失败', (e as Error).message);
      }
    },
    [api, toast],
  );

  const doKill = useCallback(
    async (name: string) => {
      try {
        await api.kill(name, 'SIGKILL');
        // 用户 2026-10-11 纠正语义：kill = **只杀进程**，注册项保留、卡片不消失。
        // 此前 SIGKILL 会连注册项一起摘掉，用户看到的是"这个元素从列表里没了"，
        // 与「杀死进程」的直觉不符。要移除请用卡片上的「移除」（DELETE）。
        toast.push(
          'success',
          `已强制杀死 ${name}`,
          '进程已被 SIGKILL 终止；注册项已保留，卡片显示为「已停止」，可直接再点「启动」',
        );
      } catch (e) {
        toast.push('error', '杀死失败', (e as Error).message);
      }
    },
    [api, toast],
  );

  /** 面板启动：在 workdir 下跑 startCommand */
  const doStart = useCallback(
    async (name: string) => {
      setStartingName(name);
      try {
        const r = await api.start(name);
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
    },
    [api, toast],
  );

  /** 面板停止：只停面板自己启动的进程组，绝不按端口乱杀别人 */
  const doStop = useCallback(
    async (name: string) => {
      try {
        const r = await api.stop(name, 'SIGTERM');
        toast.push(r.ok ? 'success' : 'warn', r.ok ? `已停止 ${name}` : `停止 ${name} 未完全成功`, r.message);
      } catch (e) {
        toast.push('error', '停止失败', (e as Error).message);
      }
    },
    [api, toast],
  );

  /** 一键启动整组：组内串行、失败不中断，所以必须把逐条结果摊开给用户看 */
  const doStartGroup = useCallback(
    async (name: string) => {
      setGroupBusy(name);
      try {
        const s = summarizeGroupAction('启动', name, (await api.startGroup(name)).items);
        toast.push(s.kind, s.title, s.detail);
      } catch (e) {
        toast.push('error', `启动 ${name} 失败`, (e as Error).message);
      } finally {
        setGroupBusy(null);
      }
    },
    [api, toast],
  );

  const doStopGroup = useCallback(
    async (name: string) => {
      setGroupBusy(name);
      try {
        const s = summarizeGroupAction('停止', name, (await api.stopGroup(name)).items);
        toast.push(s.kind, s.title, s.detail);
      } catch (e) {
        toast.push('error', `关闭 ${name} 失败`, (e as Error).message);
      } finally {
        setGroupBusy(null);
      }
    },
    [api, toast],
  );

  const doSaveGroup = useCallback(
    async (req: Parameters<typeof api.saveGroup>[0]) => {
      const saved = await api.saveGroup(req);
      toast.push(
        'success',
        `已保存服务组 ${saved.name}`,
        `${saved.members.length} 个成员${saved.autostart ? ' · 已开启开机自启' : ''}`,
      );
    },
    [api, toast],
  );

  const doDeleteGroup = useCallback(
    async (name: string) => {
      try {
        await api.deleteGroup(name);
        toast.push('info', `已删除服务组 ${name}`, '成员进程未受影响');
      } catch (e) {
        toast.push('error', '删除失败', (e as Error).message);
      }
    },
    [api, toast],
  );

  const doRunAutostart = useCallback(async () => {
    setAutostartRunning(true);
    try {
      const r = await api.runAutostart();
      const started = r.items.reduce((n, g) => n + g.items.filter((i) => i.action === 'started').length, 0);
      toast.push('success', '自启编排已执行', `本轮启动 ${started} 个服务${r.note ? ' · ' + r.note : ''}`);
    } catch (e) {
      toast.push('error', '自启编排失败', (e as Error).message);
    } finally {
      setAutostartRunning(false);
    }
  }, [api, toast]);

  /**
   * 在自启页直接开关某一组的自启。
   *
   * 为什么是**读改写整个组**（而不是新增一个 PATCH 接口）：组本身是一个整体声明，
   * 局部更新的接口会多出一条"哪些字段可局部改"的规则，而 refresh 之后服务端返回的组
   * 才是唯一的真相。这里只改一个布尔值，重发整组没有代价。
   */
  const doToggleAutostart = useCallback(
    async (group: Parameters<typeof api.saveGroup>[0] & { autostart: boolean }, next: boolean) => {
      setAutoBusy(group.name);
      try {
        await api.saveGroup({
          name: group.name,
          title: group.title,
          description: group.description,
          order: group.order,
          members: group.members,
          autostart: next,
          source: 'manual',
        });
        toast.push(
          next ? 'success' : 'info',
          next ? `已开启 ${group.name} 的开机自启` : `已关闭 ${group.name} 的开机自启`,
          next ? '面板下次被拉起时会按顺序把这组服务一并带起来' : '不再自动拉起；已经在跑的服务不受影响',
        );
      } catch (e) {
        toast.push('error', '保存自启开关失败', (e as Error).message);
      } finally {
        setAutoBusy(null);
      }
    },
    [api, toast],
  );

  /** 开关某个服务的崩溃看护 */
  const doToggleWatchdog = useCallback(
    (name: string, next: boolean) => {
      void api.toggleWatchdog(name, next).then(
        () => toast.push('success', `${name}: 看护已${next ? '开启' : '关闭'}`),
        (e: Error) => toast.push('error', '看护开关失败', e.message),
      );
    },
    [api, toast],
  );

  /**
   * 端口占用检查（注册 / 编辑弹窗共用）：只在真被占用时给提示串。
   *
   * `excludeName` 是**编辑模式必需的**：编辑一个正在运行的服务时，
   * 端口上的占用者就是它自己。不排除的话弹窗会红着脸说
   * "端口 8325 已被占用（已注册: hx-browser）" —— 用户会以为编辑被挡住了，
   * 而实际上那正是他要编辑的那一项。注册模式下不传，判据不变。
   */
  const checkPort = useCallback(
    async (port: number, excludeName?: string) => {
      const r = await api.queryPort(port);
      const others = r.services.filter((s) => s.name !== excludeName);
      // 占用者只有"它自己"时不算冲突 —— 这正是编辑场景的正常状态
      if (others.length === 0 && r.processes.length === 0) return null;
      const parts: string[] = [];
      if (others.length > 0) parts.push(`已注册: ${others.map((s) => s.name).join(', ')}`);
      if (r.processes.length > 0) parts.push(`系统进程: ${r.processes.map((p) => `PID ${p.pid}`).join(', ')}`);
      return `端口 ${port} 已被占用（${parts.join('；')}）`;
    },
    [api],
  );

  return {
    startingName,
    groupBusy,
    autoBusy,
    autostartRunning,
    copyText,
    doRegister,
    doUpdate,
    doUnregister,
    doTerminate,
    doKill,
    doStart,
    doStop,
    doStartGroup,
    doStopGroup,
    doSaveGroup,
    doDeleteGroup,
    doRunAutostart,
    doToggleAutostart,
    doToggleWatchdog,
    checkPort,
  };
}
