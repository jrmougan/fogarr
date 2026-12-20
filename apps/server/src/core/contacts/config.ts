import type { ModuleId } from "@fogarr/core/kernel";
import type { ContactUsageProvider } from "@/core/kernel";

// Lo que la agenda necesita del arranque. El núcleo no importa módulos: `src/bootstrap.ts` le
// entrega los `providers.contactUsage` de los manifiestos.

export interface ContactsConfig {
  /** Módulos que enlazan contactos, con su proveedor perezoso. */
  usage: ReadonlyArray<{ moduleId: ModuleId; load: () => Promise<ContactUsageProvider> }>;
}

let current: ContactsConfig | null = null;

/** La llama `src/bootstrap.ts` una vez (y las pruebas, con un proveedor de mentira). */
export function configureContacts(config: ContactsConfig): void {
  current = config;
}

export function contactsConfig(): ContactsConfig {
  if (!current) throw new Error("La agenda no está configurada (falta `configureContacts` en el arranque)");
  return current;
}
