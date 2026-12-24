import type { RecurrenceInput, RecurrenceResult } from "@fogarr/module-lists/domain/types";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext, JobHandler } from "@/core/kernel";

const pending = (): never => {
  throw new Error("Sin implementar");
};
export const getRecurrence = async (_ctx: HouseholdContext, _input: { listId: string }): Promise<RecurrenceResult> => pending();
export const setRecurrence = async (_ctx: HouseholdContext, _input: RecurrenceInput & { listId: string }): Promise<RecurrenceResult> => pending();
export const removeRecurrence = async (_ctx: HouseholdContext, _input: { listId: string }): Promise<RecurrenceResult> => pending();
export const runDueRecurrences: JobHandler = async () => pending();
/** Al restaurar una lista archivada: lo que tocó mientras tanto no se ejecuta de golpe; se salta a la siguiente fecha. */
export const skipMissedRuns = async (_tx: TenantDb, _now: Date, _timeZone: string, _listId: string): Promise<void> => {};
