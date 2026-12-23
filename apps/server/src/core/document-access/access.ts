import type { Expression, ExpressionBuilder, SqlBool } from "kysely";
import {
  buildPermissionIndex,
  evaluatePermission,
  isModuleId,
  type HouseholdStatus,
  type MemberRole,
  type ModuleAccess,
  type ModuleDescriptor,
  type ModuleId,
  type PermissionSubject,
} from "@fogarr/core/kernel";
import type { TenantDatabase, TenantDb } from "@/core/db";

// Quién puede LEER un documento del archivador y lo que cuelga de una entidad de un módulo
// (docs/spec/01-nucleo.md, RF-NUC-71, RF-NUC-75 d, RF-NUC-76 c y RF-NUC-167 d; apartado 7;
// 02-arquitectura-modular.md, 6.13). Es la ÚNICA regla: la aplican el archivador, la descarga
// de adjuntos, los recordatorios (lista y avisos) y la actividad.
//
// Vive fuera de `@/core/documents` porque la usan servicios de los que el archivador depende
// (adjuntos, recordatorios): dentro de él formaría un ciclo. No importa ningún servicio.
//
// Un documento se lee con `core.document.read`; si tiene entidad de origen, además con acceso
// (de lectura) a su módulo, el `readPermission` de su `EntityDef` si lo declara, y el
// `permission` de su tipo si lo declara. Falla en cerrado: una entidad o un tipo que ningún
// descriptor conoce no se lee.

/** Lo que hace falta saber de quien lee. Un `HouseholdContext` lo es. */
export interface DocumentReader {
  can(permission: string): boolean;
  canAccessModule(moduleId: ModuleId): boolean;
}

/** Lo que decide quién lee un documento (lo lleva también el evento `core.document.deleted`). */
export interface DocumentFacts {
  kind: string;
  subjectModule: string | null;
  subjectType: string | null;
}

export interface DocumentAccessConfig {
  descriptors: readonly ModuleDescriptor[];
}

let current: DocumentAccessConfig | null = null;

/** La llama `configureDocuments` (`@/core/documents`), que recibe los descriptores en el arranque. */
export function configureDocumentAccess(config: DocumentAccessConfig): void {
  current = config;
}

function descriptors(): readonly ModuleDescriptor[] {
  // Sin configurar no se enseña nada de más: se falla.
  if (!current) throw new Error("El acceso a documentos no está configurado (falta `configureDocuments` en el arranque)");
  return current.descriptors;
}

const entityOf = (moduleId: string, entityType: string) =>
  descriptors()
    .find((descriptor) => descriptor.id === moduleId)
    ?.entities.find((entity) => entity.type === entityType);

/**
 * ¿Ve quien lee lo que cuelga de esta entidad de un MÓDULO (sus adjuntos, en el archivador y al
 * descargarlos)? Módulo activo y accesible y, si la entidad declara `readPermission`, ese permiso.
 */
export function canReadModuleEntity(reader: DocumentReader, moduleId: string, entityType: string): boolean {
  if (!isModuleId(moduleId) || !reader.canAccessModule(moduleId)) return false;
  const entity = entityOf(moduleId, entityType);
  if (!entity) return false;
  return entity.readPermission === undefined || reader.can(entity.readPermission);
}

/** Permiso propio del tipo de documento, si un módulo lo declara. */
export function documentKindPermission(kind: string): string | undefined {
  for (const descriptor of descriptors()) {
    const def = (descriptor.documentKinds ?? []).find((candidate) => candidate.key === kind);
    if (def) return def.permission;
  }
  return undefined;
}

/** ¿Puede quien lee ver este documento? */
export function canReadDocument(reader: DocumentReader, facts: DocumentFacts): boolean {
  if (!reader.can("core.document.read")) return false;
  const permission = documentKindPermission(facts.kind);
  if (permission !== undefined && !reader.can(permission)) return false;
  if (facts.subjectModule === null) return true;
  return facts.subjectType !== null && canReadModuleEntity(reader, facts.subjectModule, facts.subjectType);
}

/**
 * La misma regla como condición SQL sobre `core_document`, para filtrar en la consulta (listas,
 * subconsultas) y no sobre la página ya leída.
 */
export function whereDocumentReadable(eb: ExpressionBuilder<TenantDatabase, "core_document">, reader: DocumentReader): Expression<SqlBool> {
  if (!reader.can("core.document.read")) return eb.val(false);
  const hiddenKinds: string[] = [];
  const subjects: Array<[string, string]> = [];
  for (const descriptor of descriptors()) {
    for (const def of descriptor.documentKinds ?? []) if (def.permission !== undefined && !reader.can(def.permission)) hiddenKinds.push(def.key);
    for (const entity of descriptor.entities) if (canReadModuleEntity(reader, descriptor.id, entity.type)) subjects.push([descriptor.id, entity.type]);
  }
  return eb.and([
    ...(hiddenKinds.length > 0 ? [eb("core_document.kind", "not in", hiddenKinds)] : []),
    eb.or([
      eb("core_document.subjectModule", "is", null),
      ...subjects.map(([moduleId, entityType]) => eb.and([eb("core_document.subjectModule", "=", moduleId), eb("core_document.subjectType", "=", entityType)])),
    ]),
  ]);
}

/** Subconsulta con los `id` de los documentos que quien lee puede ver (para `refId in (…)`). */
export function readableDocumentIds(db: TenantDb, reader: DocumentReader) {
  return db
    .selectFrom("core_document")
    .select("core_document.id")
    .where((eb) => whereDocumentReadable(eb, reader));
}

/** De estos documentos, los que existen en el hogar y quien lee puede ver. */
export async function readableDocumentsAmong(db: TenantDb, reader: DocumentReader, ids: readonly string[]): Promise<Set<string>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || !reader.can("core.document.read")) return new Set();
  const rows = await readableDocumentIds(db, reader).where("core_document.id", "in", wanted).execute();
  return new Set(rows.map((row) => row.id));
}

// ----- Sin contexto de hogar: los avisos del trabajo de recordatorios ------------------

interface ReadersOptions {
  disabledModules?: readonly ModuleId[] | undefined;
}

/** Miembros ACTIVOS con cuenta que cumplen `allowed`, con la misma evaluación de permisos que `ctx.can`. */
async function readersFrom(db: TenantDb, options: ReadersOptions, allowed: (reader: DocumentReader) => boolean): Promise<string[]> {
  const [household, modules, members, access] = await Promise.all([
    db.selectFrom("core_household").select("status").executeTakeFirstOrThrow(),
    db.selectFrom("core_household_module").select("moduleId").where("enabled", "=", true).execute(),
    db.selectFrom("core_member").select(["id", "role"]).where("status", "=", "ACTIVE").where("userId", "is not", null).execute(),
    db.selectFrom("core_member_module_access").select(["memberId", "moduleId", "access"]).execute(),
  ]);
  const known = descriptors();
  const index = buildPermissionIndex(known);
  const disabled = options.disabledModules ?? [];
  const enabledModules = new Set<ModuleId>(
    modules.flatMap(({ moduleId }) => (isModuleId(moduleId) && known.some((descriptor) => descriptor.id === moduleId) && !disabled.includes(moduleId) ? [moduleId] : [])),
  );
  return members
    .filter((member) => {
      const moduleAccess: Partial<Record<ModuleId, ModuleAccess>> = {};
      for (const row of access) if (row.memberId === member.id && isModuleId(row.moduleId)) moduleAccess[row.moduleId] = row.access;
      const subject: PermissionSubject = { role: member.role, householdStatus: household.status, enabledModules, moduleAccess };
      const reader: DocumentReader = {
        can: (permission) => evaluatePermission(index, subject, permission),
        canAccessModule: (moduleId) => enabledModules.has(moduleId) && moduleAccess[moduleId] !== "NONE",
      };
      return allowed(reader);
    })
    .map((member) => member.id);
}

/**
 * Miembros ACTIVOS con cuenta que pueden leer el documento AHORA (RF-NUC-75 d): los únicos que
 * reciben el aviso de su caducidad. Sin `HouseholdContext` (lo llama un trabajo). Si el documento
 * no existe, nadie.
 */
export async function documentReadersFrom(db: TenantDb, documentId: string, options: ReadersOptions = {}): Promise<string[]> {
  const document = await db.selectFrom("core_document").select(["kind", "subjectModule", "subjectType"]).where("id", "=", documentId).executeTakeFirst();
  return document ? readersFrom(db, options, (reader) => canReadDocument(reader, document)) : [];
}

/**
 * Lo mismo para una entidad de un módulo que declara `readPermission` (el aviso de renovación de un
 * contrato); `null` si no lo declara: la ve cualquiera con acceso al módulo.
 */
export async function entityReadersFrom(db: TenantDb, moduleId: string, entityType: string, options: ReadersOptions = {}): Promise<string[] | null> {
  if (entityOf(moduleId, entityType)?.readPermission === undefined) return null;
  return readersFrom(db, options, (reader) => canReadModuleEntity(reader, moduleId, entityType));
}

/** Entidades cuyo `readPermission` no tiene quien lee: ni sus recordatorios ni sus avisos se le enseñan. */
export const unreadableEntities = (reader: DocumentReader): Array<{ moduleId: ModuleId; entityType: string }> =>
  descriptors().flatMap((descriptor) =>
    descriptor.entities.filter((entity) => entity.readPermission !== undefined && !reader.can(entity.readPermission)).map((entity) => ({ moduleId: descriptor.id, entityType: entity.type })),
  );

// ----- Actividad de las entidades de los módulos ---------------------------------------

/**
 * Quién lee la ACTIVIDAD: los permisos del miembro como si todos los módulos estuvieran activos,
 * porque la de uno desactivado se sigue viendo (RF-NUC-58 y RF-NUC-111). Lo demás no cambia: su
 * rol, su acceso a cada módulo (con `NONE`, nada) y el estado del hogar. Solo para la actividad:
 * recordatorios, avisos, adjuntos y archivador usan `ctx.can`.
 */
export function activityReaderOf(
  ctx: { member: { role: MemberRole }; household: { status: HouseholdStatus } },
  accessRows: ReadonlyArray<{ moduleId: string; access: ModuleAccess }>,
): DocumentReader {
  const known = descriptors();
  const moduleAccess: Partial<Record<ModuleId, ModuleAccess>> = {};
  for (const row of accessRows) if (isModuleId(row.moduleId)) moduleAccess[row.moduleId] = row.access;
  const index = buildPermissionIndex(known);
  const enabledModules = new Set(known.map((descriptor) => descriptor.id));
  const subject: PermissionSubject = { role: ctx.member.role, householdStatus: ctx.household.status, enabledModules, moduleAccess };
  return {
    can: (permission) => evaluatePermission(index, subject, permission),
    canAccessModule: (moduleId) => enabledModules.has(moduleId) && moduleAccess[moduleId] !== "NONE",
  };
}

/**
 * Condición SQL sobre `core_activity`: lo que nombra una entidad de un módulo, también si lo anotó
 * el núcleo (marcar su recordatorio deja su título), solo para quien puede leerla. Falla en cerrado:
 * una entidad que ningún descriptor declara no se enseña. Lo del núcleo pasa.
 */
export function whereEntityActivityVisible(eb: ExpressionBuilder<TenantDatabase, "core_activity">, reader: DocumentReader): Expression<SqlBool> {
  return eb.or([
    eb("core_activity.refModule", "is", null),
    eb("core_activity.refModule", "=", "core"),
    ...descriptors().flatMap((descriptor) => {
      const types = descriptor.entities.filter((entity) => canReadModuleEntity(reader, descriptor.id, entity.type)).map((entity) => entity.type);
      return types.length > 0 ? [eb.and([eb("core_activity.refModule", "=", descriptor.id), eb("core_activity.refType", "in", types)])] : [];
    }),
  ]);
}

/** Subconsulta: documentos cuyos recordatorios siguen vivos (generales o de un módulo activo). */
export function documentsOfActiveModules(db: TenantDb, activeModules: readonly string[]) {
  return db
    .selectFrom("core_document")
    .select("core_document.id")
    .where((eb) => eb.or([eb("core_document.subjectModule", "is", null), ...(activeModules.length > 0 ? [eb("core_document.subjectModule", "in", activeModules)] : [])]));
}

// ----- Actividad de documentos ya borrados (decisión 3 de la propuesta) -----------------

/**
 * Lo que la entrada `core.document.deleted` guarda en `changes` para decidir quién la ve cuando
 * el documento ya no existe: su tipo y su entidad de origen (nunca el título).
 */
export function documentDeletionChanges(facts: DocumentFacts & { subjectId: string | null }) {
  const subject = facts.subjectModule === null ? null : { moduleId: facts.subjectModule, entityType: facts.subjectType, entityId: facts.subjectId };
  return { kind: { from: facts.kind, to: null }, subject: { from: subject, to: null } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lee lo guardado por `documentDeletionChanges`; si no tiene esa forma, `null` (nadie la ve). */
function deletionFactsOf(changes: unknown): DocumentFacts | null {
  if (!isRecord(changes) || !isRecord(changes["kind"]) || !isRecord(changes["subject"])) return null;
  const kind = changes["kind"]["from"];
  const subject = changes["subject"]["from"];
  if (typeof kind !== "string") return null;
  if (subject === null) return { kind, subjectModule: null, subjectType: null };
  if (!isRecord(subject) || typeof subject["moduleId"] !== "string" || typeof subject["entityType"] !== "string") return null;
  return { kind, subjectModule: subject["moduleId"], subjectType: subject["entityType"] };
}

/**
 * Documentos YA BORRADOS cuya actividad ve quien lee: los que podría leer hoy un documento de su
 * tipo y su entidad de origen (si el módulo está inactivo, nadie). Se calcula aquí y no en SQL:
 * son pocos por hogar y así no hace falta leer JSON en la consulta. Sin la entrada del borrado no se
 * enseña ninguna otra del documento: purgarla (RF-NUC-114) nunca destapa nada.
 */
export async function deletedReadableDocumentIds(db: TenantDb, reader: DocumentReader): Promise<string[]> {
  if (!reader.can("core.document.read")) return [];
  const rows = await db
    .selectFrom("core_activity")
    .select(["refId", "changes"])
    .where("event", "=", "core.document.deleted")
    .where("refModule", "=", "core")
    .where("refType", "=", "document")
    .execute();
  return rows.flatMap((row) => {
    const facts = deletionFactsOf(row.changes);
    return row.refId !== null && facts !== null && canReadDocument(reader, facts) ? [row.refId] : [];
  });
}

/**
 * Condición SQL sobre `core_activity`: las entradas de un documento (`core`/`document`) solo
 * para quien puede leerlo; si ya se borró, según `deletedReadableDocumentIds`. Las demás, intactas.
 */
export function whereDocumentActivityVisible(
  eb: ExpressionBuilder<TenantDatabase, "core_activity">,
  db: TenantDb,
  reader: DocumentReader,
  deletedReadableIds: readonly string[],
): Expression<SqlBool> {
  return eb.or([
    eb("core_activity.refModule", "is", null),
    eb("core_activity.refModule", "<>", "core"),
    eb("core_activity.refType", "<>", "document"),
    eb("core_activity.refId", "in", readableDocumentIds(db, reader)),
    ...(deletedReadableIds.length > 0 ? [eb("core_activity.refId", "in", [...deletedReadableIds])] : []),
  ]);
}
