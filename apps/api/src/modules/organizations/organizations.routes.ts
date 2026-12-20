import { Router, type RequestHandler } from 'express';
import {
  addMemberSchema,
  createOrganizationSchema,
  memberIdParamSchema,
  updateMemberRoleSchema,
} from '@hookrelay/contracts';
import type { OrganizationRole } from '@hookrelay/database';
import { validate } from '../../middleware/validate.js';
import type { OrganizationsController } from './organizations.controller.js';

type RequireMembership = ReturnType<
  typeof import('../../middleware/require-membership.js').createRequireMembership
>;

export function createOrganizationsRouter(
  controller: OrganizationsController,
  authenticateSession: RequestHandler,
  requireMembership: RequireMembership,
  csrfCheck: RequestHandler,
): Router {
  const router = Router();
  const requireRole = (role: OrganizationRole) => requireMembership(role);

  router.use(authenticateSession);

  router.post(
    '/organizations',
    csrfCheck,
    validate({ body: createOrganizationSchema }),
    controller.createOrganization,
  );

  router.get('/members', requireRole('VIEWER'), controller.listMembers);

  router.post(
    '/members',
    requireRole('ADMIN'),
    validate({ body: addMemberSchema }),
    controller.addMember,
  );

  router.patch(
    '/members/:memberId',
    requireRole('ADMIN'),
    validate({ params: memberIdParamSchema, body: updateMemberRoleSchema }),
    controller.updateMemberRole,
  );

  router.delete(
    '/members/:memberId',
    requireRole('ADMIN'),
    validate({ params: memberIdParamSchema }),
    controller.removeMember,
  );

  return router;
}
