// API pública de `@/core/export`: exportación de un hogar a un ZIP (docs/spec/01-nucleo.md, RF-NUC-134).
// Los módulos solo usan `exportTable` y `tableExporter` para su `providers.export`.
export { configureExports, type ExportableModule, type ExportsConfig } from "./config";
export { getCurrentExport, openExport, requestExport } from "./export.service";
export { cleanupExports, exportRunJob, EXPORT_MAX_ATTEMPTS, EXPORT_TTL_MS, runExports } from "./run";
export { ExportStorage } from "./storage";
export { exportTable, tableExporter, type TableExport } from "./tables";
