// Forma EXACTA de las políticas de seguridad a nivel de fila (RLS) de las tablas de hogar
// (03-tenancy-y-seguridad.md, apartado 4; 04-convenciones.md, apartado 5). Las migraciones
// las escriben a mano; este fichero es la referencia con la que las contrastan
// `tenant.test.ts` (texto de las migraciones) y `rls.int.test.ts` (catálogo de PostgreSQL).
//
// Políticas ESCRITAS, SIN EXIGIRLAS (decisión 0008, punto 1): ninguna migración ejecuta
// `ENABLE ROW LEVEL SECURITY`, así que PostgreSQL las ignora. Nada del servidor depende de ellas.
import { ALL_TABLES, TABLE_SCOPES, type TableName } from "./tables";

/** Variable de sesión de PostgreSQL con el hogar de la sesión (la fijará quien active RLS). */
export const RLS_HOUSEHOLD_SETTING = "fogarr.household_id";

const OWN = `"householdId" = current_setting('${RLS_HOUSEHOLD_SETTING}', true)`;

export interface RlsPolicy {
  name: string;
  table: TableName;
  command: "ALL" | "SELECT" | "INSERT" | "UPDATE" | "DELETE";
  using: string | null;
  withCheck: string | null;
}

/**
 * Políticas que debe tener una tabla: ninguna si no es de hogar; una (`FOR ALL`) si es
 * `tenant`; cuatro si es `catalog` (las filas de sistema, con hogar nulo, solo se leen).
 */
export function expectedPolicies(table: TableName): RlsPolicy[] {
  const scope = TABLE_SCOPES[table];
  if (scope === "tenant") {
    return [{ name: `${table}_household_isolation`, table, command: "ALL", using: OWN, withCheck: OWN }];
  }
  if (scope === "catalog") {
    return [
      { name: `${table}_household_select`, table, command: "SELECT", using: `"householdId" IS NULL OR ${OWN}`, withCheck: null },
      { name: `${table}_household_insert`, table, command: "INSERT", using: null, withCheck: OWN },
      { name: `${table}_household_update`, table, command: "UPDATE", using: OWN, withCheck: OWN },
      { name: `${table}_household_delete`, table, command: "DELETE", using: OWN, withCheck: null },
    ];
  }
  return [];
}

export function allExpectedPolicies(): RlsPolicy[] {
  return ALL_TABLES.flatMap((table) => expectedPolicies(table));
}

/** Sentencia `CREATE POLICY` tal como debe aparecer en la migración (espacios aparte). */
export function policySql(policy: RlsPolicy): string {
  const parts = [`CREATE POLICY "${policy.name}" ON "${policy.table}"`];
  if (policy.command !== "ALL") parts.push(`FOR ${policy.command}`);
  if (policy.using) parts.push(`USING (${policy.using})`);
  if (policy.withCheck) parts.push(`WITH CHECK (${policy.withCheck})`);
  return `${parts.join(" ")};`;
}
