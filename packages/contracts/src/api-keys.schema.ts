import { z } from 'zod';

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  expires_at: z
    .string()
    .datetime()
    .refine((val) => new Date(val).getTime() > Date.now(), {
      message: 'expires_at must be in the future',
    })
    .optional(),
});

export const apiKeyIdParamSchema = z.object({
  keyId: z.string().uuid(),
});

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;
