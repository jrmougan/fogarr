/** Opciones de la exportación CSV (`contract.expenses.exports.csv`, RF-GAS-54). */
export interface ExportCsvOptions {
  from?: string | undefined;
  to?: string | undefined;
  includeSettlements?: boolean | undefined;
  bom?: boolean | undefined;
}

/**
 * Ruta de la exportación CSV, relativa a la base de la API (`/api/v1`). Es una descarga: el
 * cliente la abre como enlace (la web) o la baja con su credencial (la aplicación), igual que
 * el contenido de un adjunto.
 */
export function exportCsvPath(householdId: string, options: ExportCsvOptions = {}): string {
  const query: string[] = [];
  if (options.from) query.push(`from=${encodeURIComponent(options.from)}`);
  if (options.to) query.push(`to=${encodeURIComponent(options.to)}`);
  if (options.includeSettlements) query.push("includeSettlements=true");
  if (options.bom) query.push("bom=true");
  return `/households/${encodeURIComponent(householdId)}/expenses/export.csv${query.length > 0 ? `?${query.join("&")}` : ""}`;
}
