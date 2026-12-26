// Fase 7: informe en `<report-dir>/<fecha>/report.{json,md}` con permisos 0600 (apartado 8.4).
// Identifica a las personas por `memberId` y nombre visible; nunca correos, hashes ni la URL
// del origen.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ImportReport } from "./run";

const MODE_LABEL = { "dry-run": "SIMULACIÓN (nada escrito)", import: "Importación", finalize: "Cambio definitivo" } as const;

/** El texto de una celda no puede romper la tabla de Markdown. */
const cell = (value: unknown) => String(value).replaceAll("|", "\\|").replaceAll("\n", " ");

export function renderReportMarkdown(report: ImportReport): string {
  const lines: string[] = [
    "# Informe de importación desde killbill",
    "",
    `- Modo: ${MODE_LABEL[report.mode]}`,
    `- fogarr ${report.fogarrVersion} · ${report.tool.name} v${report.tool.version}`,
    `- Inicio: ${report.startedAt} · duración: ${report.durationMs} ms · zona horaria: ${report.timezone}`,
    `- Confirmado (COMMIT): ${report.committed ? "sí" : "no"} · código de salida: ${report.exitCode}`,
  ];
  if (report.message) lines.push(`- Motivo: ${report.message}`);
  if (report.mode === "finalize") lines.push(`- ${cutoverLine(report)}`);

  // 1. Huella del origen.
  lines.push("", "## 1. Origen", "");
  if (report.source) {
    lines.push(`Última migración de killbill: \`${report.source.lastMigration}\``, "", "| Tabla | Filas | MAX(updatedAt) |", "|---|---|---|");
    for (const [table, count] of Object.entries(report.source.counts)) lines.push(`| ${table} | ${count} | ${report.source.maxUpdatedAt[table] ?? "—"} |`);
  } else {
    lines.push("No se leyó el origen.");
  }

  // 2. Recuentos por tabla.
  lines.push("", "## 2. Recuentos", "");
  if (Object.keys(report.sourceCounts).length > 0) {
    lines.push("| Tabla de origen | Origen | Migradas | Omitidas (motivo) |", "|---|---|---|---|");
    for (const [table, count] of Object.entries(report.sourceCounts)) {
      const omitted = Object.entries(count.omitted).map(([reason, n]) => `${n} · ${reason}`).join("; ") || "—";
      lines.push(`| ${table} | ${count.source} | ${count.migrated} | ${cell(omitted)} |`);
    }
  }
  if (report.load) {
    lines.push("", "| Tabla de destino | Creadas | Actualizadas | Sin cambios | Hijas sustituidas |", "|---|---|---|---|---|");
    for (const [table, load] of Object.entries(report.load.tables)) lines.push(`| ${table} | ${load.created} | ${load.updated} | ${load.unchanged} | ${load.replaced} |`);
    const created = Object.values(report.load.tables).reduce((total, load) => total + load.created, 0);
    const updated = Object.values(report.load.tables).reduce((total, load) => total + load.updated, 0);
    lines.push("", `**${created} filas creadas, ${updated} actualizadas.** Módulos activados: ${report.load.modulesCreated}. Entradas de actividad: ${report.load.activityCreated}.`);
    const ledger = report.load.ledger;
    lines.push(`Libro mayor regenerado: ${ledger.accountsCreated} cuentas nuevas; asientos ${ledger.transactionsCreated} nuevos, ${ledger.transactionsReplaced} sustituidos, ${ledger.transactionsRemoved} retirados, ${ledger.transactionsUnchanged} sin cambios.`);
    if (report.load.syncReset > 0) lines.push(`Sincronización reiniciada en ${report.load.syncReset} hogares (A-DEVICES-PAIRED).`);
  }
  if (Object.keys(report.created).length > 0) {
    lines.push("", "Filas creadas por la herramienta (no existen en killbill):", "");
    for (const [kind, n] of Object.entries(report.created)) lines.push(`- ${kind}: ${n}`);
  }

  // 3. Anomalías.
  lines.push("", "## 3. Anomalías", "");
  if (report.anomalies.length === 0) {
    lines.push("Ninguna.");
  } else {
    lines.push("| Código | Gravedad | Recuento | Identificadores |", "|---|---|---|---|");
    for (const item of report.anomalies) {
      const more = item.ids.length > 30 ? ` … (+${item.ids.length - 30})` : "";
      lines.push(`| ${item.code} | ${item.severity === "blocker" ? "bloqueante" : "aviso"} | ${item.count} | ${cell(item.ids.slice(0, 30).join(", "))}${more} |`);
    }
    lines.push("", "El detalle de cada anomalía (hogar, motivo, valores) está en `report.json`.");
  }

  // 4. Sumas de control.
  lines.push("", "## 4. Verificación y sumas de control", "");
  if (report.verification) {
    for (const check of report.verification.checks) lines.push(`- ${check.code}: ${check.ok ? "correcto" : "FALLA"}${check.detail ? ` (${cell(check.detail)})` : ""}`);
    lines.push("", "| Suma | Origen | Destino | ¿Coincide? |", "|---|---|---|---|");
    for (const row of report.verification.checksums) lines.push(`| ${row.name} | ${row.source} | ${row.target} | ${row.ok ? "sí" : "NO"} |`);
  } else {
    lines.push("No se llegó a la verificación.");
  }

  // 5. Saldos.
  lines.push("", "## 5. Saldos por hogar y miembro (céntimos)", "");
  if (report.balances.length > 0) {
    lines.push("| Hogar | Miembro | Nombre | killbill (fórmula) | killbill (libro) | fogarr (libro) | fogarr (fórmula) | Diferencia |", "|---|---|---|---|---|---|---|---|");
    for (const row of report.balances) {
      lines.push(`| ${row.householdId} | ${row.memberId} | ${cell(row.displayName)} | ${row.sourceFormula} | ${row.sourceLedger} | ${row.targetLedger} | ${row.targetFormula} | ${row.targetLedger - row.sourceFormula} |`);
    }
  } else {
    lines.push("Sin saldos que comparar.");
  }

  // 6. Ficheros.
  lines.push("", "## 6. Ficheros", "");
  if (report.files) {
    const f = report.files;
    lines.push(
      `- Gastos con ticket: ${f.referenced} · URL no válida: ${f.invalidUrl} · ausentes: ${f.missing} · tipo no admitido: ${f.unsupportedType}`,
      `- Ficheros distintos encontrados: ${f.found} (${f.bytesReferenced} bytes) · huérfanos: ${f.orphans} (${f.bytesOrphans} bytes)`,
      `- Adjuntos migrados: ${f.migrated}`,
    );
  }
  const copy = report.receiptCopy;
  if (copy) {
    lines.push(
      `- Fase 6: ${copy.attachments} adjuntos · copiados ahora: ${copy.copied} · ya estaban: ${copy.skipped} · enlaces nuevos: ${copy.linksCreated} · gastos con ticket fijado: ${copy.pointersSet} · bytes almacenados (WebP): ${copy.bytesStored}`,
    );
    for (const item of copy.rejected) lines.push(`- Rechazado por la canalización (${item.reason}): ${cell(item.fileName)} en ${item.householdId}`);
    for (const item of copy.failed) lines.push(`- NO copiado (${cell(item.error)}): ${cell(item.fileName)} en ${item.householdId}; relanza para reintentarlo`);
  } else if (report.mode === "import" && report.committed) {
    lines.push("- Fase 6 no ejecutada (--skip-uploads): los gastos quedan sin ticket.");
  }

  // 7. Usuarios.
  lines.push("", "## 7. Usuarios", "");
  if (report.users) {
    const { keptPasswords } = report.users;
    lines.push(`- Con contraseña en killbill: ${report.users.withPassword}`, `- Sin contraseña en killbill: ${report.users.withoutPassword}`, `- Invitados: ${report.users.guests}`);
    lines.push(`- Conservan su contraseña de fogarr: ${keptPasswords.length}${keptPasswords.length > 0 ? ` (${keptPasswords.join(", ")})` : ""}`);
    if (keptPasswords.length > 0) lines.push("", "Entran con la contraseña de fogarr, no con la de killbill: la cambiaron o se la pusieron aquí, o entraron con una versión anterior de fogarr que no permite saberlo (A-PASSWORD-KEPT).");
    lines.push(...keptFieldLines(report));
  }

  // 8. Acciones manuales.
  lines.push("", "## 8. Acciones manuales pendientes", "");
  lines.push(...(report.manualActions.length > 0 ? report.manualActions.map((item) => `- ${item}`) : ["Ninguna."]));

  // 9. Lo que no se migra por decisión del usuario (0008).
  const zero = report.anomalies.find((item) => item.code === "A-SETTLEMENT-ZERO");
  const ephemeral = report.anomalies.find((item) => item.code === "A-EPHEMERAL-ARCHIVED");
  lines.push(
    "",
    "## 9. Lo que no se migra por decisión del usuario",
    "",
    `- Liquidaciones de 0 € omitidas (A-SETTLEMENT-ZERO): ${zero ? zero.ids.join(", ") : "ninguna"}`,
    `- Espacios efímeros migrados como GROUP archivados, sin su condición de efímero (A-EPHEMERAL-ARCHIVED): ${ephemeral ? ephemeral.ids.join(", ") : "ninguno"}`,
  );

  lines.push("", "## Pendiente en esta versión de la herramienta", "", ...report.pending.map((item) => `- ${item}`), "");
  return lines.join("\n");
}

const FIELD_LABEL: Readonly<Record<string, string>> = {
  "core_user.name": "nombre de la cuenta",
  "core_user.locale": "idioma",
  "core_user.email": "correo",
  image: "imagen",
  displayName: "nombre en el hogar",
  avatar: "emoji",
  color: "color",
  name: "nombre",
  type: "tipo",
  status: "estado",
  timezone: "zona horaria",
  locale: "idioma",
  icon: "icono",
  emoji: "emoji",
  hex: "color",
  sortOrder: "orden",
  archivedAt: "archivado",
  description: "descripción",
  visibility: "visibilidad",
  dueDate: "fecha",
  quantity: "cantidad",
  note: "nota",
  aisleKey: "pasillo",
  check: "marca",
  assignedToMemberId: "asignación",
  url: "enlace",
  estimatedPriceCents: "precio estimado",
  notes: "notas",
  category: "categoría",
  paidBy: "quién paga",
  tags: "etiquetas",
  split: "importe y reparto",
  schedule: "cada cuánto y fechas",
};

const SUBJECT = { core_user: "Perfil de", core_member: "Perfil de", core_household: "Hogar", expenses_category: "Categoría", expenses_tag: "Etiqueta", expenses_recurring_series: "Serie", lists_list: "Lista", lists_item: "Lista" } as const;

/** Avisos del plan sobre lo que no se importa. `%` es el identificador. */
const EXCLUDED = [
  ["A-ACCOUNT-DELETED", "Cuenta %: borrada en fogarr, no vuelve; sus gastos compartidos llegan a nombre de su ficha"],
  ["A-HOUSEHOLD-DELETED", "Hogar %: borrado en fogarr, no vuelve, ni nada de lo suyo"],
  ["A-HOUSEHOLD-ORPHAN", "Hogar %: no se importa, solo queda gente que borró su cuenta en fogarr"],
  ["A-HOUSEHOLD-REMOVAL", "Hogar %: a la espera de borrarse en fogarr, se deja como está"],
  ["A-EXPENSE-MOVED", "Gasto %: pasado a un hogar compartido en fogarr, no vuelve al personal"],
] as const;

/** Lo que se queda como está en fogarr (8.3): por ids, sin nombres. Los artículos, contados por lista. */
function keptFieldLines(report: ImportReport): string[] {
  const { keptFields = [], keptOwners = [], deletedInFogarr = [], returnedCategories = [], untaggedExpenses = [], replacedTags = [], replacedOccurrences = [] } = report.load ?? {};
  const excluded = EXCLUDED.flatMap(([code, text]) => (report.anomalies.find((item) => item.code === code)?.ids ?? []).map((id) => `- ${text.replace("%", id)}`));
  if (excluded.length + keptFields.length + keptOwners.length + deletedInFogarr.length + returnedCategories.length + untaggedExpenses.length + replacedTags.length + replacedOccurrences.length === 0) return [];
  const unsure = (known: boolean) => (known ? "" : " (no se puede saber si se cambió en fogarr)");
  const lines = ["", "### Se conserva lo de fogarr", "", ...excluded];
  const groups = new Map<string, string[]>();
  const note = (subject: string, text: string) => groups.set(subject, [...(groups.get(subject) ?? []), text]);
  const items = new Map<string, { listId: string; label: string; count: number }>();
  for (const item of keptFields) {
    const label = `${FIELD_LABEL[`${item.table}.${item.field}`] ?? FIELD_LABEL[item.field] ?? item.field}${unsure(item.known)}`;
    if (item.table === "core_member" && item.fogarr !== undefined) lines.push(`- Miembro ${item.id} de ${item.householdId}: ${item.field === "role" ? "papel" : "estado"} ${item.fogarr}, en killbill ${item.killbill}${unsure(item.known)}`);
    else if (item.listId !== undefined) {
      const key = `${item.listId}|${label}`;
      items.set(key, { listId: item.listId, label, count: (items.get(key)?.count ?? 0) + 1 });
    } else note(`${SUBJECT[item.table]} ${item.id}`, item.fogarr === undefined ? label : `${label} ${item.fogarr}, en killbill ${item.killbill}`);
  }
  for (const { listId, label, count } of items.values()) note(`Lista ${listId}`, `${label} de ${count} artículos`);
  const deletedItems = new Map<string, number>();
  for (const { table, id, listId } of deletedInFogarr) {
    if (listId !== undefined) deletedItems.set(listId, (deletedItems.get(listId) ?? 0) + 1);
    else note(`${SUBJECT[table]} ${id}`, "borrada en fogarr, no vuelve");
  }
  for (const [listId, count] of deletedItems) note(`Lista ${listId}`, `${count} artículos borrados en fogarr, no vuelven`);
  for (const [subject, texts] of groups) lines.push(`- ${subject}: ${texts.join(", ")}`);
  for (const id of keptOwners) lines.push(`- Miembro ${id}: es propietario porque su hogar se quedaba sin ninguno`);
  for (const id of returnedCategories) lines.push(`- Categoría ${id}: borrada en fogarr, vuelve porque la usa algo importado`);
  if (untaggedExpenses.length > 0) lines.push(`- ${untaggedExpenses.length} gastos llegan sin una etiqueta que se borró en fogarr: ${untaggedExpenses.join(", ")}`);
  if (replacedOccurrences.length > 0) lines.push(`- ${replacedOccurrences.length} gastos recurrentes que habían creado los dos: queda uno, el de killbill: ${replacedOccurrences.join(", ")}`);
  for (const id of replacedTags) lines.push(`- Etiqueta ${id}: no se crea porque en fogarr ya hay otra con ese nombre; sus gastos llevan esa`);
  return lines;
}

/** Escribe el informe y devuelve la carpeta. La consola solo muestra agregados y códigos. */
export function writeReport(report: ImportReport, reportDir: string): string {
  const dir = join(reportDir, report.startedAt.replaceAll(":", "-"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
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

/** Si el cambio definitivo se ha hecho o no: es lo primero que hay que saber de esa orden. */
function cutoverLine({ cutover, exitCode }: ImportReport): string {
  if (cutover) return `Cambio definitivo HECHO: fogarr crea desde ahora ${cutover.activated.length} gastos recurrentes que venían de killbill (${cutover.paused.length + cutover.stopped.length} quedan en pausa) y ya no se importa más`;
  return exitCode === 0 ? "Cambio definitivo: ya estaba hecho" : "Cambio definitivo SIN HACER: los gastos recurrentes los sigue creando killbill; corrige lo que dice el informe y repite la orden";
}

/** Resumen para la consola: solo agregados y códigos (04-convenciones.md, registro). */
export function consoleSummary(report: ImportReport): string[] {
  const blockers = report.anomalies.filter((item) => item.severity === "blocker");
  const warnings = report.anomalies.filter((item) => item.severity === "warning");
  const lines = [`import-killbill: modo ${report.mode} · confirmado ${report.committed ? "sí" : "no"} · código ${report.exitCode}`];
  if (report.message) lines.push(`import-killbill: ${report.message}`);
  if (report.mode === "finalize") lines.push(cutoverLine(report));
  if (blockers.length > 0) lines.push(`Bloqueantes: ${blockers.map((item) => `${item.code} (${item.count})`).join(", ")}`);
  if (warnings.length > 0) lines.push(`Avisos: ${warnings.map((item) => `${item.code} (${item.count})`).join(", ")}`);
  if (report.load) {
    const created = Object.values(report.load.tables).reduce((total, load) => total + load.created, 0);
    const updated = Object.values(report.load.tables).reduce((total, load) => total + load.updated, 0);
    lines.push(`${created} filas creadas, ${updated} actualizadas${report.mode === "dry-run" ? " (simulación: revertidas)" : ""}`);
  }
  if (report.receiptCopy) lines.push(`Tickets: ${report.receiptCopy.copied} copiados, ${report.receiptCopy.skipped} ya estaban, ${report.receiptCopy.rejected.length} rechazados, ${report.receiptCopy.failed.length} con error`);
  if (report.verification) lines.push(`Verificación: ${report.verification.checks.map((check) => `${check.code} ${check.ok ? "ok" : "FALLA"}`).join(" · ")}`);
  return lines;
}

/** Quita del mensaje de un error cualquier URL de conexión (y la del origen, literal). */
export function redact(message: string, secrets: readonly string[]): string {
  let result = message;
  for (const secret of secrets) if (secret.length > 0) result = result.split(secret).join("***");
  return result.replace(/\b(mysql|postgres(?:ql)?):\/\/\S+/gi, "$1://***");
}
