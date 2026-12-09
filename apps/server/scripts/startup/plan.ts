// Decisiones PURAS del arranque del contenedor (03-tenancy-y-seguridad.md, apartado 8.4):
// qué hacer antes de migrar según la versión guardada y las migraciones pendientes.

import { compareVersions } from "@/core/config";

export { compareVersions };

/** Clave de `core_instance_setting` con la versión del servidor que migró la base de datos. */
export const SERVER_VERSION_SETTING = "server.version";

/** Migraciones presentes en la imagen que la base de datos aún no ha aplicado. */
export function pendingMigrations(onDisk: readonly string[], applied: readonly string[]): string[] {
  const done = new Set(applied);
  // Conserva el orden de aplicación del disco (primero el núcleo).
  return onDisk.filter((name) => !done.has(name));
}

export type StartupPlan =
  /** La base de datos la migró una versión MÁS NUEVA que esta imagen: no se arranca. */
  | { action: "abort"; storedVersion: string }
  /** Base de datos vacía o al día: se migra (o no hay nada que migrar) sin volcado. */
  | { action: "migrate"; backup: false; pending: string[] }
  /** Hay datos y migraciones pendientes: volcado previo y después migrar. */
  | { action: "migrate"; backup: true; pending: string[] };

export function planStartup(input: {
  imageVersion: string;
  /** `null` si la base de datos nunca ha guardado versión (instalación nueva o anterior a este control). */
  storedVersion: string | null;
  /** `null` si la tabla de registro `core_schema_migration` no existe (base de datos vacía). Identificadores `<propietario>/<nombre>`. */
  appliedMigrations: readonly string[] | null;
  migrationsOnDisk: readonly string[];
}): StartupPlan {
  const { imageVersion, storedVersion, appliedMigrations, migrationsOnDisk } = input;
  if (storedVersion !== null && compareVersions(storedVersion, imageVersion) > 0) {
    return { action: "abort", storedVersion };
  }
  const applied = appliedMigrations ?? [];
  const pending = pendingMigrations(migrationsOnDisk, applied);
  // Solo hay algo que proteger si la base de datos ya tenía un esquema aplicado.
  const hasData = applied.length > 0;
  return hasData && pending.length > 0
    ? { action: "migrate", backup: true, pending }
    : { action: "migrate", backup: false, pending };
}
