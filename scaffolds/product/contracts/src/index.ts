import { z } from 'zod';
export const greetingSchema = z.object({ message: z.string() }).strict();
