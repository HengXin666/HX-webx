import { useState, type FormEvent } from 'react';
import { Button, Card, CardContent, Input } from '@hx/ui';

/**
 * 登录页 —— **只给"从别的机器访问"的人看**。
 *
 * ## 本机根本看不到这一页
 *
 * 本机回环免认证 (见 server/src/guard.ts 的 isLoopbackRequest): 坐在本机的用户
 * 打开面板直接进主界面。这一页存在的唯一理由是 HX-WebX 绑在 `*:36000`,
 * 同网段的设备够得着 —— 那才需要证明身份。
 *
 * 第一版把本机也要求登录, 用户的评价是「连启动你都无法启动了吗？你怎么设计的？」
 * —— 那个设计错在**把安全措施放在没有威胁模型的位置**。
 */
export function LoginPage({
  onLogin,
  hint,
}: {
  onLogin: (username: string, password: string) => Promise<void>;
  hint?: string;
}) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onLogin(username, password);
    } catch (error) {
      setErr((error as Error).message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-background p-6">
      <Card className="w-full max-w-[420px]">
        <CardContent className="pt-6">
          <div className="mb-5 flex items-center gap-3">
            <div className="grid size-11 place-items-center rounded-xl bg-primary/15">
              <span className="icon-[solar--server-square-linear] size-6 text-primary" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-foreground">HX-Webx</h1>
              <p className="text-xs text-muted-foreground">本地统一认证中心</p>
            </div>
          </div>

          <p className="mb-5 text-[13px] leading-relaxed text-muted-foreground">
            你正在从**别的机器**访问本机服务。登录一次，之后本机的各个服务面板
            （gh-pool / HX-Pxy / HX-Email / qBittorrent …）都不用再单独登录了。
          </p>

          <form onSubmit={submit} className="space-y-3.5">
            <label className="block">
              <span className="mb-1.5 block text-xs text-muted-foreground">用户名</span>
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoFocus
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs text-muted-foreground">口令</span>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="首次启动时服务端日志 / INITIAL-PASSWORD.txt 里给过"
              />
            </label>

            {err && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {err}
              </div>
            )}

            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !password}>
              {busy ? '登录中…' : '登录'}
            </Button>
          </form>

          {hint && <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{hint}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
