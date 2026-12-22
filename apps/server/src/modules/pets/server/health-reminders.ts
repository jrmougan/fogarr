import type { PetRow, PetsSource } from "./common";
const todo = () => new Error("Mascotas: pendiente");
/** Declara los avisos de pautas y de visitas de una mascota en casa. */
export async function syncHealthReminders(_source: PetsSource, _pet: PetRow): Promise<void> { throw todo(); }
/** Desactiva sus pautas, cancela sus visitas programadas y retira sus avisos. */
export async function stopHealth(_source: PetsSource, _petId: string): Promise<void> { throw todo(); }
