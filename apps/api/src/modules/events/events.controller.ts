import type { Request, Response } from 'express';
import { listEventsQuerySchema, type IngestEventInput } from '@hookrelay/contracts';
import { AppError } from '../../errors/app-error.js';
import type { EventsService } from './events.service.js';

export class EventsController {
  constructor(private readonly service: EventsService) {}

  ingest = async (req: Request, res: Response): Promise<void> => {
    const key = req.header('Idempotency-Key');
    if (key !== undefined && (key.length === 0 || key.length > 255)) {
      throw new AppError(
        'VALIDATION_ERROR',
        422,
        'Idempotency-Key must be between 1 and 255 characters',
      );
    }
    const result = await this.service.ingest(
      res.locals.organizationId as string,
      req.body as IngestEventInput,
      key,
    );
    res.status(202).json({
      event_id: result.event.publicId,
      status: 'ACCEPTED',
      created_at: result.event.createdAt.toISOString(),
    });
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const query = listEventsQuerySchema.parse(req.query);
    const result = await this.service.list(res.locals.organizationId as string, query);
    res.status(200).json(result);
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.getById(
      res.locals.organizationId as string,
      req.params.eventId as string,
    );
    res.status(200).json({ data });
  };
}
