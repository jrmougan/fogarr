import { isCurrent, lockIfExists, type PetsSource } from "./common";
import { stopCare, syncCareReminders } from "./care-reminders";
import { stopHealth, syncHealthReminders } from "./health-reminders";

// Los recordatorios de una mascota, puestos al día. Idempotente: si todo está bien no escribe nada, así que
// no repite avisos. Las pautas y las visitas son de `health-reminders.ts`; las tomas y las rutinas, de
// `care-reminders.ts`.

/** Declara todo lo de una mascota, con ella ya bloqueada en `source.db`. */
export async function refreshPet(source: PetsSource, petId: string): Promise<void> {
  const pet = await lockIfExists(source.db, petId);
  if (!pet) return;
  if (!isCurrent(pet)) return;
  await syncHealthReminders(source, pet);
  await syncCareReminders(source, pet);
}

/** Deja de cuidarse (fallecida o cedida, RF-MAS-07): desactiva pautas, medicaciones y rutinas y retira sus avisos, también las tomas sin confirmar. */
export async function stopPet(source: PetsSource, petId: string): Promise<void> {
  await stopHealth(source, petId);
  await stopCare(source, petId);
}
