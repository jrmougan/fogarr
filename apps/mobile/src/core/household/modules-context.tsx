import { createContext, useContext, type ReactNode } from "react";
import type { MobileRegistry } from "./registry";

const RegistryContext = createContext<MobileRegistry | null>(null);

/** El núcleo no importa `@/modules/registry`: lo recibe del `_layout` raíz por contexto. */
export function ModulesProvider({ registry, children }: { registry: MobileRegistry; children: ReactNode }) {
  return <RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>;
}

export function useMobileRegistry(): MobileRegistry {
  const value = useContext(RegistryContext);
  if (!value) throw new Error("useMobileRegistry: falta <ModulesProvider>");
  return value;
}
