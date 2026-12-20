import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";

/** Lo que el servicio necesita del arranque: el núcleo no importa módulos. */
export interface RemindersConfig {
  descriptors?: readonly ModuleDescriptor[];
  /** Módulos retirados de la instancia (`FOGARR_DISABLED_MODULES`): sus recordatorios están en pausa. */
  disabledModules?: readonly ModuleId[];
  /** ¿Existe la clave en los mensajes de `es`? Sin ella no se comprueban las claves. */
  hasMessage?: (key: string) => boolean;
}

let current: RemindersConfig = {};

/** La llama `src/bootstrap.ts` una vez, con los descriptores del registro y los textos. */
export function configureReminders(config: RemindersConfig): void {
  current = config;
}

export const remindersConfig = (): RemindersConfig => current;

/** Error de PROGRAMACIÓN de un módulo que declara un recordatorio (no llega a ocurrir por lo que haga un usuario). */
export class ReminderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReminderError";
  }
}
