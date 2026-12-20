import type { Cost, CostLinkInput, CostLinkOutput, CostListInput, CostSummary, Page } from "@fogarr/core/contract";
import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { CostSharedFields, HouseholdContext } from "@/core/kernel";

export interface RecordCostInput {
  source: EntityRef;
  subject: EntityRef;
  amountCents: number;
  date: string;
  description: string;
  paidByMemberId?: string | undefined;
  categoryHint?: string | undefined;
  attachmentIds?: string[] | undefined;
  createExpense?: boolean | undefined;
}
export type CostPatch = Partial<Pick<RecordCostInput, "amountCents" | "date" | "description" | "categoryHint" | "createExpense">> & { paidByMemberId?: string | null | undefined };
export type CostRange = { from?: string | undefined; to?: string | undefined };
export type ProviderChange = Partial<CostSharedFields> | { deleted: true };

const todo = (): never => {
  throw new Error("TODO costes");
};
export async function lockCostSource(_tx: TenantDb, _source: EntityRef): Promise<void> { todo(); }
export async function recordCost(_ctx: HouseholdContext, _input: RecordCostInput, _t: Translate): Promise<Cost> { return todo(); }
export async function updateCost(_ctx: HouseholdContext, _source: EntityRef, _patch: CostPatch, _t: Translate): Promise<Cost> { return todo(); }
export async function removeCost(_ctx: HouseholdContext, _source: EntityRef, _options?: { deleteExpense?: boolean }): Promise<{ expense: "none" | "deleted" | "kept" }> { return todo(); }
export async function getCostFor(_ctx: HouseholdContext, _source: EntityRef, _t: Translate): Promise<Cost | null> { return todo(); }
export async function listCostsBySubject(_ctx: HouseholdContext, _subject: EntityRef, _range: CostRange | undefined, _t: Translate): Promise<Cost[]> { return todo(); }
export async function sumCostsBySubject(_ctx: HouseholdContext, _subject: EntityRef, _range?: CostRange): Promise<{ totalCents: number; count: number }> { return todo(); }
export async function syncFromProvider(_ctx: HouseholdContext, _providerRefId: string, _change: ProviderChange): Promise<void> { todo(); }
export async function listCosts(_ctx: HouseholdContext, _input: CostListInput, _t: Translate): Promise<Page<Cost> & { summary: CostSummary }> { return todo(); }
export async function linkCosts(_ctx: HouseholdContext, _input: CostLinkInput): Promise<CostLinkOutput> { return todo(); }
