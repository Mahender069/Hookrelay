import { deliveryListQuerySchema, type DeliveryListQuery } from '@hookrelay/contracts';
import type { Request, Response } from 'express';
import type { DeliveriesService } from './deliveries.service.js';

export class DeliveriesController {
  constructor(private readonly service: DeliveriesService) {}

  list = async (req: Request, res: Response): Promise<void> => {
    const query = deliveryListQuerySchema.parse(req.query) as DeliveryListQuery;
    const data = await this.service.list(res.locals.organizationId as string, query);
    res.status(200).json(data);
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.getById(
      res.locals.organizationId as string,
      req.params.deliveryId as string,
    );
    res.status(200).json({ data });
  };

  attempts = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.listAttempts(
      res.locals.organizationId as string,
      req.params.deliveryId as string,
    );
    res.status(200).json({ data });
  };
}
