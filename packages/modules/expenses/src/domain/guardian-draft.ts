// Tutores en el formulario de un gasto (docs/spec/02-gastos.md, RF-GAS-19): quién respondería de cada
// parte si se guardara ahora, con las mismas reglas que el servidor. Puro.
import { effectiveGuardians, guardiansForEdit, type GuardianMember, type SplitCharge } from "./guardians";

/** Parte de un gasto guardado, con lo que se cargó a cada tutor. */
export interface StoredShare {
  memberId: string;
  chargedTo?: ReadonlyArray<{ memberId: string; amountCents: number }> | undefined;
}

/** Los cargos guardados de un gasto, tal como los da la API en sus partes. */
export function chargesOfSplits(splits: readonly StoredShare[]): SplitCharge[] {
  return splits.flatMap((split) => (split.chargedTo ?? []).map((charge) => ({ dependentMemberId: split.memberId, guardianMemberId: charge.memberId, amountCents: charge.amountCents })));
}

/**
 * Tutores que valdrían al guardar: en un alta, los actuales; al editar (`stored`), quien ya participaba
 * conserva los de entonces (CA3). `members` son TODOS los miembros, en orden canónico.
 */
export function guardianshipForDraft(
  members: readonly GuardianMember[],
  profiles: ReadonlyArray<{ memberId: string; guardianMemberIds?: readonly string[] | undefined }>,
  stored?: readonly StoredShare[],
): Map<string, string[]> {
  const rows = profiles.flatMap((profile) => (profile.guardianMemberIds ?? []).map((guardianMemberId) => ({ dependentMemberId: profile.memberId, guardianMemberId })));
  const current = effectiveGuardians(members, rows);
  if (!stored) return current;
  return guardiansForEdit({ parts: stored, charges: chargesOfSplits(stored) }, current, members.map((member) => member.id));
}
