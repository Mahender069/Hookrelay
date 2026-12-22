import { z } from 'zod';

export const deliveryRequestedSchema = z.object({
  message_id: z.string().uuid(),
  message_type: z.literal('DELIVERY_REQUESTED'),
  delivery_id: z.string().uuid(),
  created_at: z.string().datetime(),
});

export type DeliveryRequestedMessage = z.infer<typeof deliveryRequestedSchema>;

export const deliveryListQuerySchema = z.object({
  status: z
    .enum(['PENDING', 'PROCESSING', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED', 'CANCELLED'])
    .optional(),
  endpoint_id: z.string().uuid().optional(),
  event_id: z
    .string()
    .regex(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
});

export type DeliveryListQuery = z.infer<typeof deliveryListQuerySchema>;

export const deliveryIdParamSchema = z.object({
  deliveryId: z.string().regex(/^dlv_[0-9A-HJKMNP-TV-Z]{26}$/),
});

export const bulkReplaySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(100),
  })
  .default({});

export type BulkReplayInput = z.infer<typeof bulkReplaySchema>;
