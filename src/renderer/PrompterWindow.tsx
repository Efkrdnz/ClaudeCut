import { useEffect, useState } from 'react';
import { Teleprompter } from './modules/teleprompter/Teleprompter';

/** Full-window prompter for a second monitor / prompter glass: index.html#prompter=<scriptId> */
export function PrompterWindow() {
  const read = () => new URLSearchParams(location.hash.slice(1)).get('prompter');
  const [id, setId] = useState(read);
  useEffect(() => {
    const on = () => setId(read());
    window.addEventListener('hashchange', on);
    document.title = 'ARK VIDEO · Prompter';
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return <Teleprompter scriptId={id} standalone />;
}
