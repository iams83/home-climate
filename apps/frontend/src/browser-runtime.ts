import { z } from 'zod';

// Run before contracts/product schemas: CSP forbids Zod's eval capability probe.
z.config({ jitless: true });
