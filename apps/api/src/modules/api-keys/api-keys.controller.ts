import type { Request, Response } from 'express';
import type { CreateApiKeyInput } from '@hookrelay/contracts';
import type { ApiKeysService } from './api-keys.service.js';

export class ApiKeysController {
  constructor(private readonly service: ApiKeysService) {}

  create = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.createApiKey(
      res.locals.organizationId as string,
      req.body as CreateApiKeyInput,
    );
    res.status(201).json({ data });
  };

  list = async (_req: Request, res: Response): Promise<void> => {
    const data = await this.service.listApiKeys(res.locals.organizationId as string);
    res.status(200).json({ data });
  };

  revoke = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.revokeApiKey(
      res.locals.organizationId as string,
      req.params.keyId as string,
      res.locals.userId as string,
    );
    res.status(200).json({ data });
  };
}
