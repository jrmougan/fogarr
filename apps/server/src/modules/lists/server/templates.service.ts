import type { Page } from "@fogarr/core/contract";
import type { Template, TemplateApplied, TemplateCreateInput, TemplateSummary, TemplateUpdateInput } from "@fogarr/module-lists/domain/types";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import type { ListRow } from "./lists.repo";

const pending = (): never => {
  throw new Error("Sin implementar");
};
export const listTemplates = async (_ctx: HouseholdContext): Promise<Page<TemplateSummary>> => pending();
export const getTemplate = async (_ctx: HouseholdContext, _input: { templateId: string }): Promise<Template> => pending();
export const createTemplate = async (_ctx: HouseholdContext, _input: TemplateCreateInput): Promise<Template> => pending();
export const updateTemplate = async (_ctx: HouseholdContext, _input: TemplateUpdateInput & { templateId: string }): Promise<Template> => pending();
export const deleteTemplate = async (_ctx: HouseholdContext, _input: { templateId: string }): Promise<{ deleted: boolean }> => pending();
export const applyTemplate = async (_ctx: HouseholdContext, _input: { listId: string; templateId: string }): Promise<TemplateApplied> => pending();

/** Quién y cuándo añade: una petición o el trabajo de la recurrencia (`memberId: null`). */
export interface TemplateSource {
  now: Date;
  memberId: string | null;
}
/**
 * Añade a `list` (ya bloqueada, o recién insertada en `tx`) lo de la plantilla que no esté ya pendiente.
 * NO sube la revisión, ni anota la sincronización, ni emite: devuelve qué ha creado para que lo haga quien llama.
 */
export const addTemplateItems = async (_source: TemplateSource, _tx: TenantDb, _list: ListRow, _templateId: string): Promise<{ itemIds: string[]; sectionIds: string[]; skipped: number }> => pending();
