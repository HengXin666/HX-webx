// Remote sign-in to the local auth center; loopback callers never see this page
import { useState, type FormEvent } from 'react';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Button } from '@hx/ui/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@hx/ui/ui/card';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Server } from 'lucide-react';

export function LoginPage({ onLogin }: { onLogin: (username: string, password: string) => Promise<void> }) {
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
    <div className="grid min-h-svh place-items-center bg-background p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-2 grid size-10 place-items-center rounded-lg bg-brand text-brand-foreground">
            <Server className="size-5" />
          </div>
          <CardTitle>登录 HX-Webx</CardTitle>
          <CardDescription>你正在从别的机器访问本机服务; 登录一次, 本机各服务面板都不用再单独登录</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <Field label="用户名">
              <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus />
            </Field>
            <Field label="口令" description="首次启动时服务端日志 / INITIAL-PASSWORD.txt 里给过">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </Field>
            {err && (
              <Alert variant="destructive">
                <AlertDescription>{err}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" disabled={busy || !password}>
              {busy ? '登录中…' : '登录'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
