// The renderer's CSP forbids eval; tell zod not to probe for it.
import { z } from 'zod';

z.config({ jitless: true });
