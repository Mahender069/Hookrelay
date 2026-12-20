import type { Request, Response } from 'express';
import type {
  CreateEndpointInput,
  ListEndpointsQuery,
  ReplaceSubscriptionsInput,
  UpdateEndpointInput,
} from '@hookrelay/contracts';
import type { EndpointsService } from './endpoints.service.js';

function getOrgId(res: Response): string {
  return res.locals.organizationId as string;
}

function getUserId(res: Response): string {
  return res.locals.userId as string;
}

function getEndpointId(req: Request): string {
  return req.params.endpointId as string;
}

export class EndpointsController {
  constructor(private readonly service: EndpointsService) {}

  create = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.createEndpoint(
      getOrgId(res),
      req.body as CreateEndpointInput,
    );
    res.status(201).json({ data });
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.listEndpoints(
      getOrgId(res),
      req.query as ListEndpointsQuery,
    );
    res.status(200).json({ data });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.getEndpoint(getOrgId(res), getEndpointId(req));
    res.status(200).json({ data });
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.updateEndpoint(
      getOrgId(res),
      getEndpointId(req),
      req.body as UpdateEndpointInput,
    );
    res.status(200).json({ data });
  };

  disable = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.disableEndpoint(getOrgId(res), getEndpointId(req));
    res.status(200).json({ data });
  };

  replaceSubscriptions = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.replaceSubscriptions(
      getOrgId(res),
      getEndpointId(req),
      req.body as ReplaceSubscriptionsInput,
    );
    res.status(200).json({ data });
  };

  rotateSecret = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.rotateSecret(
      getOrgId(res),
      getEndpointId(req),
      getUserId(res),
    );
    res.status(200).json({ data });
  };
}
