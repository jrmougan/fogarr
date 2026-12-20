import type { ArchiveEntry, Document, DocumentCreateInput, DocumentListInput, DocumentRemoveOutput, DocumentUpdateInput, Page } from "@fogarr/core/contract";
import type { EntityRef, ModuleId } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";

// ESQUELETO: lo implementa el equipo del archivador. Las firmas son el contrato con el router,
// las entidades, la exportación y los módulos: no se cambian sin avisar.

const todo = (): never => {
  throw new Error("Sin implementar");
};

export async function listDocuments(_ctx: HouseholdContext, _input: DocumentListInput): Promise<Page<ArchiveEntry>> {
  return todo();
}
export async function getDocument(_ctx: HouseholdContext, _documentId: string): Promise<Document> {
  return todo();
}
export async function createDocument(_ctx: HouseholdContext, _input: DocumentCreateInput): Promise<Document> {
  return todo();
}
export async function updateDocument(_ctx: HouseholdContext, _input: DocumentUpdateInput & { documentId: string }): Promise<Document> {
  return todo();
}
export async function removeDocument(_ctx: HouseholdContext, _documentId: string): Promise<DocumentRemoveOutput> {
  return todo();
}
/** Para los módulos: los documentos (sin archivar) de una entidad que el miembro puede leer. */
export async function listDocumentsFor(_ctx: HouseholdContext, _ref: EntityRef): Promise<Document[]> {
  return todo();
}
/** Para la pantalla de inicio de un módulo: los que caducan antes de `before`, de todas sus entidades. */
export async function listExpiringDocuments(_ctx: HouseholdContext, _opts: { moduleId: ModuleId; before: string }): Promise<Document[]> {
  return todo();
}
/** El módulo archiva su entidad: archiva sus documentos con `archivedWithSubject` y cancela sus avisos. */
export async function archiveDocumentsFor(_ctx: HouseholdContext, _ref: EntityRef, _opts?: { tx?: TenantDb }): Promise<void> {
  return todo();
}
/** El módulo recupera su entidad: vuelven SOLO los que archivó `archiveDocumentsFor`, con su aviso. */
export async function restoreDocumentsFor(_ctx: HouseholdContext, _ref: EntityRef, _opts?: { tx?: TenantDb }): Promise<void> {
  return todo();
}
/** El módulo borra su entidad: borra sus documentos, sus enlaces y sus recordatorios. */
export async function removeDocumentsFor(_ctx: HouseholdContext, _ref: EntityRef, _opts?: { tx?: TenantDb }): Promise<void> {
  return todo();
}
/** Resolutor de `core`/`document` para `resolveEntities`: solo los que el miembro puede leer. */
export async function resolveDocuments(_ctx: HouseholdContext, _ids: string[]): Promise<Array<{ id: string; title: string; subtitle?: string; href: string }>> {
  return todo();
}
