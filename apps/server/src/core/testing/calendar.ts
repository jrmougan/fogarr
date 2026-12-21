// Proveedor de agenda DE PRUEBA (RF-NUC-100 y RF-NUC-104). Ningún módulo aporta todavía
// elementos a la agenda (Mascotas, Vehículos y Mantenimiento llegan en las fases 6b a 6d): las
// pruebas sustituyen `providers.calendar` de un manifiesto por este, sin tocar el módulo.
import type { CalendarItem, CalendarProvider, HouseholdContext, ServerModuleManifest } from "@/core/kernel";
import type { ModuleId } from "@fogarr/core/kernel";

export type FakeCalendarBehavior =
  /** Devuelve los elementos registrados para el hogar (por defecto). */
  | { mode: "items" }
  /** Tarda `ms` en responder (para el plazo de 2 s). */
  | { mode: "slow"; ms: number }
  /** Lanza un error. */
  | { mode: "throw" };

interface FakeState {
  items: Map<string, CalendarItem[]>;
  behavior: FakeCalendarBehavior;
  /** Llamadas recibidas: hogar, miembro y rango. */
  calls: Array<{ householdId: string; memberId: string; range: { from: string; to: string } }>;
}

const states = new Map<ModuleId, FakeState>();

function stateOf(moduleId: ModuleId): FakeState {
  let state = states.get(moduleId);
  if (!state) {
    state = { items: new Map(), behavior: { mode: "items" }, calls: [] };
    states.set(moduleId, state);
  }
  return state;
}

/** Elementos que el proveedor de `moduleId` devolverá en ese hogar (sustituye a los anteriores). */
export function setFakeCalendarItems(moduleId: ModuleId, householdId: string, items: CalendarItem[]): void {
  stateOf(moduleId).items.set(householdId, items);
}

export function setFakeCalendarBehavior(moduleId: ModuleId, behavior: FakeCalendarBehavior): void {
  stateOf(moduleId).behavior = behavior;
}

export function fakeCalendarCalls(moduleId: ModuleId): FakeState["calls"] {
  return stateOf(moduleId).calls;
}

export function resetFakeCalendar(): void {
  states.clear();
}

/** El proveedor falso de un módulo. Devuelve lo registrado sin filtrar: el núcleo debe filtrar. */
export function fakeCalendarProvider(moduleId: ModuleId): CalendarProvider {
  return {
    async list(ctx: HouseholdContext, range, { signal }) {
      const state = stateOf(moduleId);
      state.calls.push({ householdId: ctx.householdId, memberId: ctx.member.id, range });
      const { behavior } = state;
      if (behavior.mode === "throw") throw new Error("proveedor de prueba roto");
      if (behavior.mode === "slow") {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, behavior.ms);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      return state.items.get(ctx.householdId) ?? [];
    },
  };
}

/** Los mismos manifiestos, con `providers.calendar` falso en los módulos indicados. Úsalo con `defineRegistry`. */
export function withFakeCalendarProviders(manifests: readonly ServerModuleManifest[], moduleIds: readonly ModuleId[]): ServerModuleManifest[] {
  return manifests.map((manifest) =>
    moduleIds.includes(manifest.descriptor.id)
      ? { ...manifest, providers: { ...manifest.providers, calendar: async () => fakeCalendarProvider(manifest.descriptor.id) } }
      : manifest,
  );
}
