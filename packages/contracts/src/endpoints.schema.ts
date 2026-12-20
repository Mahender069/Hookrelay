import { z } from 'zod';

export const EVENT_TYPE_REGEX = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/;

export const eventTypeSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(EVENT_TYPE_REGEX, 'Event type must match ^[a-z0-9_]+(\\.[a-z0-9_]+)*$');

export const createEndpointSchema = z.object({
  name: z.string().trim().min(1).max(120),
  url: z.string().trim().min(1).max(2048),
  timeout_ms: z.number().int().min(1000).max(30000).default(5000),
  subscriptions: z
    .array(eventTypeSchema)
    .min(1)
    .max(100)
    .transform((items) => [...new Set(items)]),
});

export const updateEndpointSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    url: z.string().trim().min(1).max(2048).optional(),
    timeout_ms: z.number().int().min(1000).max(30000).optional(),
    is_active: z.boolean().optional(),
  })
  .refine((val) => Object.values(val).some((v) => v !== undefined), {
    message: 'At least one field must be provided',
  });

export const replaceSubscriptionsSchema = z.object({
  subscriptions: z
    .array(eventTypeSchema)
    .max(100)
    .transform((items) => [...new Set(items)]),
});

export const listEndpointsQuerySchema = z.object({
  is_active: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
});

export const endpointIdParamSchema = z.object({
  endpointId: z.string().uuid(),
});

export type CreateEndpointInput = z.infer<typeof createEndpointSchema>;
export type UpdateEndpointInput = z.infer<typeof updateEndpointSchema>;
export type ReplaceSubscriptionsInput = z.infer<typeof replaceSubscriptionsSchema>;
export type ListEndpointsQuery = z.infer<typeof listEndpointsQuerySchema>;
