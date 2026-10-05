import { StrictMode } from 'react';
// React 19 的 react-dom/client **移除了 default export**, 只有命名导出
// （keys = [createRoot, hydrateRoot, version]）。写 `import ReactDOM from "react-dom/client"`
// 会让 ReactDOM 是 undefined, createRoot 调用直接抛错, 且页面**白屏无提示**。
// 这个坑是 2026-09-27 gh-pool 从 React 18 升 19 时踩到的, 同一条规矩: 升级后必须实测页面。
import { createRoot } from 'react-dom/client';
import App from './App';
import { ToastProvider } from './hooks/useToast';
import './index.css';

const el = document.getElementById('root');
if (!el) throw new Error('找不到 #root 挂载点');

createRoot(el).render(
 <StrictMode>
 <ToastProvider>
 <App />
 </ToastProvider>
 </StrictMode>,
);
