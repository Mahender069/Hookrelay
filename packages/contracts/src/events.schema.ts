import { z } from 'zod';
import { eventTypeSchema } from './endpoints.schema.js';

export const ingestEventSchema = z.object({
  event_type: eventTypeSchema,
  data: z.record(z.string(), z.unknown()),
  source_id: z.string().max(160).optional(),
});

export const listEventsQuerySchema = z.object({
  event_type: eventTypeSchema.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
});

export type IngestEventInput = z.infer<typeof ingestEventSchema>;
export type ListEventsQuery = z.infer<typeof listEventsQuerySchema>;
