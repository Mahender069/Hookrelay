import type { Request, Response } from 'express';
import type {
  AddMemberInput,
  CreateOrganizationInput,
  UpdateMemberRoleInput,
} from '@hookrelay/contracts';
import type { OrganizationRole } from '@hookrelay/database';
import type { OrganizationsService } from './organizations.service.js';

export class OrganizationsController {
  constructor(private readonly service: OrganizationsService) {}

  createOrganization = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.createOrganization(
      res.locals.userId as string,
      req.body as CreateOrganizationInput,
    );
    res.status(201).json({ data });
  };

  listMembers = async (_req: Request, res: Response): Promise<void> => {
    const data = await this.service.listMembers(res.locals.organizationId as string);
    res.status(200).json({ data });
  };

  addMember = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.addMember(
      res.locals.organizationId as string,
      res.locals.role as OrganizationRole,
      req.body as AddMemberInput,
    );
    res.status(201).json({ data });
  };

  updateMemberRole = async (req: Request, res: Response): Promise<void> => {
    const data = await this.service.updateMemberRole(
      res.locals.organizationId as string,
      res.locals.role as OrganizationRole,
      req.params.memberId as string,
      req.body as UpdateMemberRoleInput,
    );
    res.status(200).json({ data });
  };

  removeMember = async (req: Request, res: Response): Promise<void> => {
    await this.service.removeMember(
      res.locals.organizationId as string,
      res.locals.role as OrganizationRole,
      req.params.memberId as string,
    );
    res.status(204).send();
  };
}
