import { z } from 'zod';

export const organizationRoleSchema = z.enum(['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER']);

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(1).max(160),
});

export const addMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  role: organizationRoleSchema,
});

export const updateMemberRoleSchema = z.object({
  role: organizationRoleSchema,
});

export const memberIdParamSchema = z.object({
  memberId: z.string().uuid(),
});

export type OrganizationRoleInput = z.infer<typeof organizationRoleSchema>;
export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>;
export type AddMemberInput = z.infer<typeof addMemberSchema>;
export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;
