import { z } from 'zod';

// Run before the protocol constructs schemas to avoid probing eval under CSP.
z.config({ jitless: true });
