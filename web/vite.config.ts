import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// 后端 HX-Webx 服务端 (面板 API)。开发模式下把 /api 与 /proxy 转过去。
const target = process.env.HXWEBX_API_TARGET ?? 'http://127.0.0.1:36000';
const port = Number(process.env.HXWEBX_WEB_PORT ?? 5174);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port,
    // ⚠️ 必须显式 host: Vite 不传 --host 时**只监听 [::1]**, 而注册项写 127.0.0.1,
    //    于是"直连地址"是 000 而 localhost 是 200 (2026-10-05 在 jungle-web 上实测)。
    host: '127.0.0.1',
    proxy: {
      '/api': { target, changeOrigin: true },
      '/proxy': { target, changeOrigin: true, ws: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
