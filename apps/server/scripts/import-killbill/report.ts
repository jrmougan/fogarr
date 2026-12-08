// Fase 7: informe en `<report-dir>/<fecha>/report.{json,md}` con permisos 0600 (apartado 8.4).
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ImportReport } from "./types";

const MODE_LABEL = { "dry-run": "SIMULACIÓN (nada escrito)", import: "Importación", finalize: "Sellado" } as const;

export function renderReportMarkdown(report: ImportReport): string {
  const lines = [
    "# Informe de importación desde killbill",
    "",
    `- Modo: ${MODE_LABEL[report.mode]}`,
    `- Inicio: ${report.startedAt} · duración: ${report.durationMs} ms · zona horaria: ${report.timezone}`,
    `- Herramienta: ${report.tool.name} v${report.tool.version}`,
    `- Confirmado (COMMIT): ${report.committed ? "sí" : "no"}`,
    `- Código de salida: ${report.exitCode}`,
    "",
    "## Origen",
    "",
  ];
  if (report.source) {
    lines.push(`Última migración de killbill: \`${report.source.lastMigration}\``, "", "| Tabla | Filas |", "|---|---|");
    for (const [table, count] of Object.entries(report.source.counts)) lines.push(`| ${table} | ${count} |`);
  } else {
    lines.push("No se leyó el origen.");
  }
  lines.push("", "## Anomalías", "");
  if (report.anomalies.length === 0) {
    lines.push("Ninguna.");
  } else {
    lines.push("| Código | Gravedad | Recuento | Identificadores |", "|---|---|---|---|");
    for (const item of report.anomalies) {
      const severity = item.severity === "blocker" ? "bloqueante" : "aviso";
      lines.push(`| ${item.code} | ${severity} | ${item.count} | ${item.ids.slice(0, 20).join(", ")} |`);
    }
  }
  lines.push("", "## Verificación", "");
  if (report.verification) {
    for (const check of report.verification.checks) {
      lines.push(`- ${check.code}: ${check.ok ? "correcto" : "FALLA"}${check.detail ? ` (${check.detail})` : ""}`);
    }
  } else {
    lines.push("No se llegó a la verificación.");
  }
  lines.push("", "## Pendiente en esta versión de la herramienta", "", ...report.pending.map((item) => `- ${item}`), "");
  return lines.join("\n");
}

/** Escribe el informe y devuelve la carpeta. La consola solo muestra agregados y códigos. */
export function writeReport(report: ImportReport, reportDir: string): string {
  const dir = join(reportDir, report.startedAt.replaceAll(":", "-"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [name, content] of [
    ["report.json", `${JSON.stringify(report, null, 2)}\n`],
    ["report.md", renderReportMarkdown(report)],
  ] as const) {
    const path = join(dir, name);
    writeFileSync(path, content, { mode: 0o600 });
    chmodSync(path, 0o600);
  }
  return dir;
}
