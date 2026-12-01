import './zodConfig'; // must run before any module defines a schema
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './app/App';
import { PrompterWindow } from './PrompterWindow';
import './styles/app.css';

const qc = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 5_000 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      {location.hash.startsWith('#prompter') ? <PrompterWindow /> : <App />}
    </QueryClientProvider>
  </StrictMode>,
);
