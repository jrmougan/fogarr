import { createContext, useContext, type ReactNode } from "react";

/**
 * El hogar abierto (`/h/{householdId}/…`), publicado por la pila del hogar
 * (`h/[householdId]/_layout`), que es la ruta dueña del segmento.
 *
 * Por qué no `useLocalSearchParams()` en cada pantalla: en expo-router 58, al PULSAR una
 * pestaña se navega a su ruta sin los parámetros del segmento padre, y la pantalla lee
 * `householdId` = undefined (solo la pestaña inicial, abierta por URL, lo recibe). Las
 * pantallas del hogar lo leen de aquí.
 */
const HouseholdIdContext = createContext<string | null>(null);

export function HouseholdIdProvider({ householdId, children }: { householdId: string; children: ReactNode }) {
  return <HouseholdIdContext.Provider value={householdId}>{children}</HouseholdIdContext.Provider>;
}

/** El identificador del hogar abierto. Fuera de `/h/{householdId}` es un error de programación. */
export function useHouseholdId(): string {
  const householdId = useContext(HouseholdIdContext);
  if (!householdId) throw new Error("useHouseholdId fuera de la pila del hogar (/h/{householdId})");
  return householdId;
}
