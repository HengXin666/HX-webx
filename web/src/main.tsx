import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@hx/ui/theme';
import { Toaster } from '@hx/ui/ui/sonner';
import { TooltipProvider } from '@hx/ui/ui/tooltip';
import App from './App';
import './index.css';

const el = document.getElementById('root');
if (!el) throw new Error('找不到 #root 挂载点');

createRoot(el).render(
  <StrictMode>
    <ThemeProvider defaultMode="system">
      <TooltipProvider delayDuration={300}>
        <App />
        <Toaster position="bottom-right" closeButton />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
);
