import { forEachHousehold } from "@/core/jobs";
import { logger, type JobHandler } from "@/core/kernel";
import { materializeHousehold } from "./recurring.service";

/**
 * Trabajo `expenses.recurring.materialize` (docs/spec/02-gastos.md, RF-GAS-51): cada hora
 * recorre los hogares `ACTIVE` con Gastos activo y crea las ocurrencias vencidas de sus
 * series, comparando con «hoy» en la zona horaria de cada hogar. No lleva datos: todo sale
 * de la base de datos, así que repetirlo tras un fallo o un apagado es inocuo. Solo se
 * registran recuentos, nunca descripciones ni importes.
 */
export const materializeRecurring: JobHandler = async (_payload, run) => {
  const totals = { created: 0, failed: 0 };
  const visited = await forEachHousehold("expenses", { now: run.now, signal: run.signal }, async (scope) => {
    const result = await materializeHousehold(scope);
    totals.created += result.created;
    totals.failed += result.failed;
  });
  if (totals.created > 0 || totals.failed > 0) {
    logger.info({ job: "expenses.recurring.materialize", households: visited.visited, created: totals.created, seriesFailed: totals.failed }, "gastos recurrentes materializados");
  }
};
