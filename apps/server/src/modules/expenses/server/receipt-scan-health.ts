import { sql } from "kysely";
import type { EventSource } from "@/core/events";
import { notifyFrom } from "@/core/notifications";
import type { OcrAttempt } from "./ocr/chain";

// Salud del OCR (docs/spec/02-gastos.md, RF-GAS-30 CA2): avisa cuando el PRIMER proveedor de la cadena
// falla varias lecturas seguidas del hogar, aunque otro las salve. `attempts` guarda todos los intentos,
// también el bueno, y su primer elemento es siempre el del primer proveedor.

/** Lecturas seguidas en las que falla el primer proveedor para avisar. */
export const DEGRADED_STREAK = 5;

/**
 * Se llama en la transacción que guarda una lectura, después de insertarla. La racha son las lecturas
 * posteriores a la última en la que el primer intento fue bueno o de otro proveedor. Esa lectura, y no la
 * primera fallida, da nombre a la racha en `dedupeKey`: con varias a la vez, cuál es la primera fallida
 * puede cambiar cuando se confirma otra que empezó antes.
 */
export async function reportDegradedOcr(source: EventSource, attempts: readonly OcrAttempt[]): Promise<void> {
  const [first] = attempts;
  if (!first || first.ok) return;
  const tx = source.db;
  // De una en una: dos lecturas a la vez no verían cada una el fallo de la otra, y ninguna contaría cinco.
  await tx.lockKey("expenses.ocrHealth");
  const last = await tx
    .selectFrom("expenses_receipt_scan")
    .select(["id", "createdAt"])
    .where((eb) => sql<boolean>`(${eb.ref("attempts")} -> 0 ->> 'provider' is distinct from ${first.provider} or ${eb.ref("attempts")} -> 0 ->> 'ok' is distinct from 'false')`)
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  let streak = tx.selectFrom("expenses_receipt_scan").select("id").limit(DEGRADED_STREAK);
  if (last) streak = streak.where((eb) => eb.or([eb("createdAt", ">", last.createdAt), eb.and([eb("createdAt", "=", last.createdAt), eb("id", ">", last.id)])]));
  if ((await streak.execute()).length < DEGRADED_STREAK) return;

  const dedupeKey = `expenses.ocr:degraded:${first.provider}:${last?.id ?? "start"}`;
  // Ya avisada: `notifyFrom` no la repetiría, pero pediría otra conexión con la clave tomada en cada fallo de la racha.
  if (await tx.selectFrom("core_notification").select("id").where("dedupeKey", "=", dedupeKey).limit(1).executeTakeFirst()) return;

  const admins = await tx.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").where("role", "in", ["OWNER", "ADMIN"]).execute();
  await notifyFrom(
    { householdId: source.householdId, db: tx, actorMemberId: null, now: source.now },
    {
      type: "expenses.ocr.degraded",
      recipients: admins.map((member) => member.id),
      titleKey: "expenses.notifications.ocrDegraded.title",
      bodyKey: "expenses.notifications.ocrDegraded.body",
      params: { count: DEGRADED_STREAK },
      dedupeKey,
    },
  );
}
