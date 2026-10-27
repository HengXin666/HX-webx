import type {
  GroupRequest,
  LogResult,
  RegisterRequest,
  ServiceGroupView,
  ServiceView,
  UpdateServiceRequest,
} from '../types';
import { RegisterModal, toFormValues } from './RegisterModal';
import { GroupModal } from './GroupModal';
import { LogModal } from './LogModal';

/**
 * 面板的四个弹窗 —— 注册 / 编辑 / 日志 / 服务组.
 *
 * 从 App.tsx 抽出来的判据: 它们渲染在 Shell 之外, 与页面主体没有任何 DOM 关系,
 * 只共享一批回调. 留在 App 里时那七十行 JSX 把 页面归属 与 弹窗归属 两件事混在一屏,
 * 而 App 的职责本来就该只剩前者 (同一条划分见 hooks/useServiceActions 文件头).
 *
 * 三条边界都原样保留:
 *  - 编辑弹窗复用 RegisterModal (同一套字段与校验), 差别只有 initial 预填与注册名只读;
 *  - 每个弹窗的 key 用服务名或组名, 换一项时强制重挂载, 避免上一项的输入残留;
 *  - 编辑时的 onCheckPort 传入自己名字作为排除项, 否则正在运行的自己会被报成 端口已被占用.
 */
export function PanelDialogs({
  showRegister,
  onCloseRegister,
  register,
  checkPort,
  logSvc,
  onCloseLogs,
  logs,
  editSvc,
  onCloseEdit,
  update,
  groupEdit,
  onCloseGroup,
  services,
  saveGroup,
}: {
  showRegister: boolean;
  onCloseRegister: () => void;
  register: (req: RegisterRequest) => Promise<void>;
  checkPort: (port: number, excludeName?: string) => Promise<string | null>;
  /** 日志弹窗打开的服务 (null = 关着) */
  logSvc: ServiceView | null;
  onCloseLogs: () => void;
  logs: (name: string, tail?: number) => Promise<LogResult>;
  /** 编辑目标 (null = 关着) */
  editSvc: ServiceView | null;
  onCloseEdit: () => void;
  update: (name: string, req: UpdateServiceRequest) => Promise<void>;
  groupEdit: { open: boolean; group: ServiceGroupView | null };
  onCloseGroup: () => void;
  services: ServiceView[];
  saveGroup: (req: GroupRequest) => Promise<void>;
}) {
  return (
    <>
      <RegisterModal
        open={showRegister}
        onClose={onCloseRegister}
        onSubmit={register}
        onCheckPort={checkPort}
      />

      {logSvc && <LogModal svc={logSvc} onClose={onCloseLogs} onFetch={logs} />}

      {editSvc && (
        <RegisterModal
          key={`edit-${editSvc.name}`}
          open
          initial={toFormValues(editSvc)}
          onClose={onCloseEdit}
          onSubmit={register}
          onEdit={(req) => update(editSvc.name, req)}
          onCheckPort={(port) => checkPort(port, editSvc.name)}
        />
      )}

      {groupEdit.open && (
        <GroupModal
          key={groupEdit.group?.name ?? '__new__'}
          open={groupEdit.open}
          group={groupEdit.group}
          services={services}
          onClose={onCloseGroup}
          onSubmit={saveGroup}
        />
      )}
    </>
  );
}
