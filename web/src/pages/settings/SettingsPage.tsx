// Settings sections live in the path (/settings/:section)
import { Button } from '@hx/ui/ui/button';
import { CopyField } from '@hx/ui/ui/copy-field';
import { Field } from '@hx/ui/ui/field';
import { Tabs, TabsList, TabsTrigger } from '@hx/ui/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@hx/ui/ui/toggle-group';
import { useTheme, type ThemeAccent, type ThemeMode } from '@hx/ui/theme';
import { LogOut } from 'lucide-react';
import { useResource } from '../../data/store';
import { IDLE_AFTER, IDLE_PERIOD } from '../../data/store';
import { STREAM_FALLBACK_PERIOD } from '../../data/stream';
import { AI_PROMPT } from '../../domain/aiPrompt';
import { fmtDuration, fmtTime } from '../../domain/format';
import { href, SETTINGS_SECTIONS, type SettingsSection } from '../../route';
import { navigate } from '../../router';
import { ACCENTS, MODES } from '../../shell/ThemeMenu';
import type { ServerInfo } from '../../types';
import { MetaList, PageHeader, Section } from '../../ui/kit';
import { CredentialsSection } from './CredentialsSection';

const LABEL: Record<SettingsSection, string> = { general: '通用', credentials: '凭据', ai: 'AI 接入', about: '关于' };

function General() {
  const { mode, accent, setMode, setAccent } = useTheme();
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="外观">
        <div className="flex flex-col gap-4">
          <Field label="主题">
            <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(v) => v && setMode(v as ThemeMode)}>
              {MODES.map((m) => (
                <ToggleGroupItem key={m.value} value={m.value}>
                  {m.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
          <Field label="强调色">
            <ToggleGroup type="single" variant="outline" size="sm" value={accent} onValueChange={(v) => v && setAccent(v as ThemeAccent)}>
              {ACCENTS.map((a) => (
                <ToggleGroupItem key={a.value} value={a.value} data-theme={a.value}>
                  <span className="size-2.5 rounded-full bg-brand" aria-hidden />
                  {a.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
        </div>
      </Section>
      <Section title="刷新">
        <MetaList
          rows={[
            ['节奏', `实时流 (/api/stream) 连着时, 快照变了才拉一次, 另每 ${STREAM_FALLBACK_PERIOD / 1000}s 兜底; 流断开时每 3s 问一次, 没有变化只回 304`],
            ['空闲', `${IDLE_AFTER / 1000}s 没有操作后放慢到每 ${IDLE_PERIOD / 1000}s`],
            ['后台', '标签页隐藏时完全暂停, 回到前台立即刷新'],
            ['按需', '日志, 看护明细, 应用, 事件与通知配置只在对应页面打开时拉取'],
          ]}
        />
      </Section>
    </div>
  );
}

function About({ session, onLogout }: { session: { local: boolean; username: string | null }; onLogout: () => void }) {
  // The full /api/info (host, data dir, exec reason) is read only while this section is open
  const info = useResource<ServerInfo>('infoFull', 10_000).data;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="服务端">
        <MetaList
          rows={[
            ['版本', info?.version ?? '—'],
            ['已运行', fmtDuration(info?.uptimeSec)],
            ['启动于', fmtTime(info?.startedAt)],
            ['执行通道', info ? `${info.execMode} · ${info.execDetail}` : '—'],
            info?.execReason ? ['不可用原因', info.execReason] : null,
            ['启动/停止', info?.launchEnabled ? '可用' : '已禁用 (KILL_ENABLED=false)'],
            ['监听', info ? info.listen.join(', ') || '—' : '—'],
            ['用户', info ? `uid ${info.hostUid} · gid ${info.hostGid}` : '—'],
            ['数据目录', <span className="font-mono">{info?.dataDir ?? '—'}</span>],
            ['定时提醒', '已移到 HX-Island, 面板不再提供'],
          ]}
        />
      </Section>
      <Section title="会话">
        <MetaList rows={[['登录', session.local ? '本机回环, 免登录' : `已登录: ${session.username ?? '—'}`]]} />
        {!session.local && (
          <Button className="mt-3" size="sm" variant="outline" onClick={onLogout}>
            <LogOut /> 退出登录
          </Button>
        )}
      </Section>
    </div>
  );
}

export function SettingsPage({ section, session, onLogout }: { section: SettingsSection; session: { local: boolean; username: string | null }; onLogout: () => void }) {
  return (
    <>
      <PageHeader title="设置" />
      <Tabs value={section} onValueChange={(v) => navigate(href({ page: 'settings', section: v as SettingsSection }))}>
        <TabsList variant="line">
          {SETTINGS_SECTIONS.map((s) => (
            <TabsTrigger key={s} value={s}>
              {LABEL[s]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {section === 'general' && <General />}
      {section === 'credentials' && <CredentialsSection />}
      {section === 'ai' && (
        <Section title="给 AI 的接入提示词" description="复制给写代码的 AI, 它就会在启动服务后把服务注册进来">
          <CopyField value={AI_PROMPT} multiline maxHeight={480} mono={false} size="sm" />
        </Section>
      )}
      {section === 'about' && <About session={session} onLogout={onLogout} />}
    </>
  );
}
