import type { ResolvedEntity } from "@fogarr/core/contract";
import type { EntityRef } from "@fogarr/core/kernel";
import type { HouseholdContext } from "@/core/kernel";

// Cómo resuelve la agenda las referencias de `contacts.usages` (RF-NUC-166 d). Es
// `resolveEntities` de `@/core/entities`, pero la agenda no puede importarlo: `@/core/entities`
// importa `@/core/contacts` (para resolver `core`/`contact`) y el ciclo lo prohíbe
// `lint:boundaries`. Lo entrega el arranque.

/** Las referencias que existen y el miembro puede ver, resueltas (aplica la visibilidad de cada una). */
export type ContactUsageResolver = (ctx: HouseholdContext, refs: EntityRef[]) => Promise<ResolvedEntity[]>;

let current: ContactUsageResolver | null = null;

/** La llama `src/bootstrap.ts` una vez, con `resolveEntities`. */
export function configureContactUsageResolver(resolver: ContactUsageResolver): void {
  current = resolver;
}

export function contactUsageResolver(): ContactUsageResolver {
  if (!current) throw new Error("La agenda no sabe resolver entidades (falta `configureContactUsageResolver` en el arranque)");
  return current;
}
