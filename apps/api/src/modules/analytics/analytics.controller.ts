import type { Request, Response } from 'express';
import {
  analyticsOverviewQuerySchema,
  analyticsTimeseriesQuerySchema,
  type AnalyticsOverviewQuery,
  type AnalyticsTimeseriesQuery,
} from '@hookrelay/contracts';
import type { AnalyticsService } from './analytics.service.js';

export class AnalyticsController {
  constructor(private readonly service: AnalyticsService) {}

  overview = async (req: Request, res: Response): Promise<void> => {
    const query = analyticsOverviewQuerySchema.parse(req.query) as AnalyticsOverviewQuery;
    const data = await this.service.overview(res.locals.organizationId as string, query);
    res.status(200).json({ data });
  };

  timeseries = async (req: Request, res: Response): Promise<void> => {
    const query = analyticsTimeseriesQuerySchema.parse(req.query) as AnalyticsTimeseriesQuery;
    const data = await this.service.timeseries(res.locals.organizationId as string, query);
    res.status(200).json({ data });
  };
}
