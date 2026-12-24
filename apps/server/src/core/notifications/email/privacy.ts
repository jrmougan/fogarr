import { buildPermissionIndex, roleAtLeast, type ModuleDescriptor } from "@fogarr/core/kernel";

/**
 * ¿Puede ir el título de este aviso en un correo? Solo si lo que nombra lo ve cualquiera del hogar:
 * ni salud, ni contratos, ni documentos. Ante la duda, no. Los de la cuenta no pasan por aquí.
 */
export function mayNameInMail(descriptors: readonly ModuleDescriptor[], ref: { refModule: string | null; refType: string | null }): boolean {
  // Los recordatorios que escribe una persona no tienen entidad: su aviso apunta a ellos mismos.
  if (ref.refModule === "core") return ref.refType === "reminder";
  const entity = descriptors.find((descriptor) => descriptor.id === ref.refModule)?.entities.find((candidate) => candidate.type === ref.refType);
  if (!entity || entity.privateReminderTitles) return false;
  if (entity.readPermission === undefined) return true;
  const permission = buildPermissionIndex(descriptors).get(entity.readPermission);
  return permission !== undefined && roleAtLeast("LIMITED", permission.minRole);
}
