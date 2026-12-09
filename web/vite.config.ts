import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const target = process.env.HXWEBX_API_TARGET ?? 'http://127.0.0.1:36000';
const port = Number(process.env.HXWEBX_WEB_PORT ?? 5174);
const proxy = {
  '/api': { target, changeOrigin: true },
  '/proxy': { target, changeOrigin: true, ws: true },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // @hx/ui is a file: link with its own node_modules; one copy of each shared runtime keeps hooks, the toast store and icons single
  resolve: { dedupe: ['react', 'react-dom', 'sonner', 'lucide-react'] },
  // Vite listens on [::1] only without an explicit host, while registrations use 127.0.0.1
  server: { port, host: '127.0.0.1', proxy },
  preview: { port, host: '127.0.0.1', proxy },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 700 },
});
