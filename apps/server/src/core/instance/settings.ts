import type { Kysely } from "kysely";
import { HOUSEHOLD_CREATION_POLICIES, type HouseholdCreationPolicy } from "@fogarr/core/kernel";
import { jsonb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";

// Ajustes de la instancia que se cambian desde `/admin/settings` (docs/spec/01-nucleo.md,
// RF-NUC-22, RF-NUC-67 y RF-NUC-77), en `core_instance_setting`. Sin caché: se leen al crear un
// hogar y al subir un fichero, y un cambio vale en la petición siguiente, también entre réplicas.

export interface InstancePolicies {
  householdCreation: HouseholdCreationPolicy;
  /** Cuota de los hogares sin cuota propia, en MB; `null`: sin límite. */
  defaultAttachmentQuotaMb: number | null;
}

const KEYS = ["householdCreation", "defaultAttachmentQuotaMb"] as const satisfies ReadonlyArray<keyof InstancePolicies>;

/** Un valor ausente o que no se entiende vale lo que por defecto. */
export async function readInstancePolicies(db: Kysely<DB> = getRootDb()): Promise<InstancePolicies> {
  const rows = await db.selectFrom("core_instance_setting").select(["key", "value"]).where("key", "in", KEYS).execute();
  const values = new Map<string, unknown>(rows.map((row) => [row.key, row.value]));
  const creation = values.get("householdCreation");
  const quota = values.get("defaultAttachmentQuotaMb");
  return {
    householdCreation: HOUSEHOLD_CREATION_POLICIES.find((policy) => policy === creation) ?? "anyUser",
    defaultAttachmentQuotaMb: typeof quota === "number" && Number.isInteger(quota) && quota > 0 ? quota : null,
  };
}

/** Escribe los ajustes completos. Quien llama ha comprobado que es administrador. */
export async function writeInstancePolicies(db: Kysely<DB>, policies: InstancePolicies, now: Date): Promise<void> {
  for (const key of KEYS) await writeInstanceSetting(db, key, policies[key], now);
}

export async function writeInstanceSetting(db: Kysely<DB>, key: string, value: unknown, now: Date): Promise<void> {
  await db
    .insertInto("core_instance_setting")
    .values({ key, value: jsonb(value), isEncrypted: false, updatedAt: now })
    .onConflict((conflict) => conflict.column("key").doUpdateSet({ value: jsonb(value), updatedAt: now }))
    .execute();
}

export async function readInstanceSetting(key: string, db: Kysely<DB> = getRootDb()): Promise<unknown> {
  return (await db.selectFrom("core_instance_setting").select("value").where("key", "=", key).executeTakeFirst())?.value ?? null;
}
