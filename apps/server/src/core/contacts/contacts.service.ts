import type { Contact, ContactCreateInput, ContactListInput, ContactRemoveOutput, ContactUpdateInput, ContactUsages, Page } from "@fogarr/core/contract";
import type { HouseholdContext } from "@/core/kernel";

// ESQUELETO: lo implementa el equipo de la agenda. Las firmas son el contrato con el router,
// las entidades, la exportación y los módulos: no se cambian sin avisar.

/** Lo que un módulo puede pintar de un contacto sin copiarlo (02-arquitectura-modular.md, 6.12). */
export interface ContactSummary {
  id: string;
  name: string;
  kinds: string[];
  phone: string | null;
  phoneAlt: string | null;
  emergencyPhone: string | null;
  archivedAt: string | null;
}

const todo = (): never => {
  throw new Error("Sin implementar");
};

export async function listContacts(_ctx: HouseholdContext, _input: ContactListInput): Promise<Page<Contact>> {
  return todo();
}
export async function getContact(_ctx: HouseholdContext, _contactId: string): Promise<Contact> {
  return todo();
}
export async function createContact(_ctx: HouseholdContext, _input: ContactCreateInput): Promise<Contact> {
  return todo();
}
export async function updateContact(_ctx: HouseholdContext, _input: ContactUpdateInput & { contactId: string }): Promise<Contact> {
  return todo();
}
export async function removeContact(_ctx: HouseholdContext, _contactId: string): Promise<ContactRemoveOutput> {
  return todo();
}
export async function contactUsages(_ctx: HouseholdContext, _contactId: string): Promise<ContactUsages> {
  return todo();
}
/** Para los módulos: los contactos pedidos que existen en el hogar (los archivados también). */
export async function getContacts(_ctx: HouseholdContext, _ids: readonly string[]): Promise<Map<string, ContactSummary>> {
  return todo();
}
/** Para los módulos, antes de guardar un `<papel>ContactId`: 404 si no es de este hogar. */
export async function assertContact(_ctx: HouseholdContext, _contactId: string): Promise<void> {
  return todo();
}
/** Resolutor de `core`/`contact` para `resolveEntities` (RF-NUC-164): nombre, icono y ruta relativa. */
export async function resolveContacts(_ctx: HouseholdContext, _ids: string[]): Promise<Array<{ id: string; title: string; subtitle?: string; href: string }>> {
  return todo();
}
