import type { ModuleId } from "@fogarr/core/kernel";
import type { CalendarProvider } from "@/core/kernel";

/** Un `providers.calendar` del registro, cargado bajo demanda. */
export interface CalendarProviderEntry {
  moduleId: ModuleId;
  load: () => Promise<CalendarProvider>;
}

/** Lo que la agenda necesita del arranque: el núcleo no importa módulos. */
export interface CalendarConfig {
  providers: readonly CalendarProviderEntry[];
  /** Plazo de cada proveedor; solo las pruebas lo cambian. Por defecto, `CALENDAR_PROVIDER_TIMEOUT_MS`. */
  providerTimeoutMs?: number;
}

let current: CalendarConfig | null = null;

/** La llama `src/bootstrap.ts` una vez, con los proveedores del registro. */
export function configureCalendar(config: CalendarConfig): void {
  current = config;
}

export function calendarConfig(): CalendarConfig {
  if (!current) throw new Error("La agenda no está configurada (configureCalendar)");
  return current;
}
