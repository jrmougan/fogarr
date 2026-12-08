import { z } from "zod";
import { HOUSEHOLD_STATUSES, HOUSEHOLD_TYPES, MEMBER_ROLES } from "../kernel/roles";
import { openEnum } from "../lib/open-enum";

/** `GET /api/v1/meta`: identidad del servidor y negociación de versiones. */
export const serverMetaSchema = z.object({
  app: z.literal("fogarr"),
  serverVersion: z.string(),
  api: z.object({
    version: z.number().int(),
    revision: z.number().int(),
    minClientRevision: z.number().int(),
  }),
  instanceName: z.string(),
  features: z.object({
    push: openEnum(["expo", "off"]),
    ocr: z.boolean(),
    ephemeral: z.boolean(),
    oidc: z.boolean(),
  }),
});
export type ServerMeta = z.infer<typeof serverMetaSchema>;

/** Módulo de un hogar, con `name` e `icon` ya resueltos por el servidor. */
export const householdModuleSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
  /** `false` si el tipo de hogar no admite el módulo. */
  allowed: z.boolean(),
  name: z.string(),
  icon: z.string(),
  version: z.number().int(),
});
export type HouseholdModule = z.infer<typeof householdModuleSchema>;

/** `households.get`: hogar, mi miembro, módulos y permisos efectivos. */
export const householdDetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: openEnum(HOUSEHOLD_TYPES),
  status: openEnum(HOUSEHOLD_STATUSES),
  timezone: z.string(),
  currency: z.string(),
  locale: z.string(),
  member: z.object({
    id: z.string(),
    displayName: z.string(),
    role: openEnum(MEMBER_ROLES),
  }),
  modules: z.array(householdModuleSchema),
  permissions: z.array(z.string()),
});
export type HouseholdDetail = z.infer<typeof householdDetailSchema>;
