import { sql, type RawBuilder } from "kysely";
import { jsonb } from "@/core/db";

// Estado de la tarjeta en `core_member.preferences.firstSteps`: `open` o `closed`; sin la clave,
// nunca se abrió. La columna guarda más preferencias: todo se escribe fusionando.

/** Preferencias con las que nace un miembro que debe ver sus primeros pasos. */
export const FIRST_STEPS_OPEN = jsonb({ firstSteps: "open" });

/** Abre la tarjeta de quien vuelve a un hogar, salvo que ya tuviera estado: cerrada, no reaparece. */
export const openedUnlessKnown = (preferences: RawBuilder<unknown>): RawBuilder<string> =>
  sql<string>`${FIRST_STEPS_OPEN}::jsonb || coalesce(${preferences}, '{}'::jsonb)`;

export const closed = (preferences: RawBuilder<unknown>): RawBuilder<string> =>
  sql<string>`coalesce(${preferences}, '{}'::jsonb) || ${jsonb({ firstSteps: "closed" })}::jsonb`;
