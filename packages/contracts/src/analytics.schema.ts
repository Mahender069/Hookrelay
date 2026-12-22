import { z } from 'zod';

const analyticsRangeFields = {
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
};

const withValidRange = <T extends { from?: Date; to?: Date }>(schema: z.ZodType<T>) =>
  schema.refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, {
    message: 'from must be earlier than or equal to to',
    path: ['to'],
  });

export const analyticsOverviewQuerySchema = withValidRange(z.object(analyticsRangeFields));

export const analyticsTimeseriesQuerySchema = withValidRange(
  z.object({
    ...analyticsRangeFields,
    bucket: z.enum(['minute', 'hour', 'day']).default('hour'),
    endpoint_id: z.string().uuid().optional(),
  }),
);

export type AnalyticsOverviewQuery = z.infer<typeof analyticsOverviewQuerySchema>;
export type AnalyticsTimeseriesQuery = z.infer<typeof analyticsTimeseriesQuerySchema>;
