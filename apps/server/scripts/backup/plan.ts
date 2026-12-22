// Decisión PURA de `fogarr restore`: con qué confirmación se puede restaurar.

export interface RestoreTarget {
  /** Tablas en el esquema `public`. */
  tables: number;
  /** Usuarios y hogares, o `null` si la base de datos no tiene el esquema de fogarr. */
  users: number | null;
  households: number | null;
}

/** ¿Hay algo que perder? Usuarios u hogares, o tablas que no son de fogarr. */
export function targetHasData(target: RestoreTarget): boolean {
  if (target.users === null || target.households === null) return target.tables > 0;
  return target.users > 0 || target.households > 0;
}

export type RestoreConfirmation =
  /** Se puede restaurar sin preguntar. */
  | { action: "proceed" }
  /** Hay terminal: se pregunta. Con datos, hay que escribir el nombre de la base de datos. */
  | { action: "ask"; expect: "yes" | "database-name" }
  /** No se restaura. */
  | { action: "refuse"; reason: string };

/**
 * `fogarr restore` nunca pisa datos sin una confirmación explícita:
 * - base de datos SIN datos: basta `--yes` (o responder «s» en el terminal);
 * - base de datos CON datos: hace falta además `--overwrite` (o escribir su nombre en el
 *   terminal). `--yes` solo no basta: un guion con `--yes` contra la base equivocada no borra nada.
 */
export function restoreConfirmation(input: { hasData: boolean; yes: boolean; overwrite: boolean; interactive: boolean }): RestoreConfirmation {
  const { hasData, yes, overwrite, interactive } = input;
  if (hasData) {
    if (yes && overwrite) return { action: "proceed" };
    if (interactive && !yes) return { action: "ask", expect: "database-name" };
    return {
      action: "refuse",
      reason: yes
        ? "la base de datos de destino TIENE DATOS: para sustituirlos añade --overwrite (además de --yes)"
        : "la base de datos de destino TIENE DATOS y no hay terminal para confirmar: repite con --yes --overwrite",
    };
  }
  if (yes) return { action: "proceed" };
  if (interactive) return { action: "ask", expect: "yes" };
  return { action: "refuse", reason: "no hay terminal para confirmar: repite con --yes" };
}

/** ¿Vale lo que se ha escrito? Sin datos, «s», «si» o «sí»; con datos, SOLO el nombre exacto de la base de datos. */
export function isRestoreConfirmed(expect: "yes" | "database-name", answer: string, databaseName: string): boolean {
  const typed = answer.trim();
  return expect === "database-name" ? typed === databaseName : ["s", "si", "sí"].includes(typed.normalize("NFC").toLowerCase());
}
