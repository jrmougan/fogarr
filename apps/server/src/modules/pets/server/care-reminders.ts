import type { PetRow, PetsSource } from "./common";
const todo = () => new Error("Mascotas: pendiente");
/** Declara los avisos de las tomas y de las rutinas PROPIAS de una mascota en casa (las de todas las mascotas no son de ninguna). */
export async function syncCareReminders(_source: PetsSource, _pet: PetRow): Promise<void> { throw todo(); }
/** Cancela sus medicaciones, desactiva sus rutinas y retira sus avisos, también las tomas sin confirmar. */
export async function stopCare(_source: PetsSource, _petId: string): Promise<void> { throw todo(); }
