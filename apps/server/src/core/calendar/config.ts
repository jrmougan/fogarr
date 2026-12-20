import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import type { TranslatorFactory } from "@/core/i18n";
import type { Actor, CalendarProvider, HouseholdContext } from "@/core/kernel";

/** Un `providers.calendar` del registro, cargado bajo demanda. */
export interface CalendarProviderEntry {
  moduleId: ModuleId;
  load: () => Promise<CalendarProvider>;
}

/** Lo que la agenda necesita del arranque: el núcleo no importa módulos. */
export interface CalendarConfig {
  providers: readonly CalendarProviderEntry[];
  descriptors: readonly ModuleDescriptor[];
  /** Módulos retirados de la instancia (`FOGARR_DISABLED_MODULES`). */
  disabledModules: readonly ModuleId[];
  /** `FOGARR_URL` sin barra final: la URL de un feed y los enlaces de sus elementos. */
  publicUrl: string;
  /** Traductor por idioma: el feed ICS sale en el idioma del hogar. */
  translator: TranslatorFactory;
  /**
   * Resolución ÚNICA del contexto de hogar (`loadHouseholdContext` de `@/core/households`), para
   * la descarga del feed. Se inyecta: `@/core/households` ya depende de esta carpeta (la baja de
   * un miembro borra sus feeds).
   */
  loadHouseholdContext: (actor: Actor, householdId: string, now: Date) => Promise<{ ctx: HouseholdContext }>;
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
