import type { Contact, ContactCreateInput, ContactListInput, ContactRemoveOutput, ContactUpdateInput, ContactUsages, Page } from "@fogarr/core/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";
import { ForbiddenError, NotFoundError, roleAtLeast, type EntityRef, type ModuleId } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import { instantFromDb, keysetPage, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import { logger, type HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { contactsConfig } from "./config";
import { contactUsageResolver } from "./resolve";

// Agenda de contactos del hogar (docs/spec/01-nucleo.md, RF-NUC-165 y RF-NUC-166). Un contacto
// es del hogar, no de un módulo: los módulos guardan solo su identificador (`<papel>ContactId`,
// con clave compuesta y `ON DELETE SET NULL`) y lo pintan con `getContacts`.
//
// Ni la actividad, ni los eventos, ni el registro llevan nombres, teléfonos, correos ni
// direcciones: solo el identificador (RF-NUC-165 g).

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

const selectContacts = (db: TenantDb) => db.selectFrom("core_contact").selectAll();
type ContactRow = Awaited<ReturnType<ReturnType<typeof selectContacts>["executeTakeFirstOrThrow"]>>;

/** Campos opcionales que se escriben tal cual (`null` los vacía al editar). */
const OPTIONAL_FIELDS = ["contactName", "phone", "phoneAlt", "emergencyPhone", "email", "website", "address", "taxId", "openingHours", "notes", "rating"] as const;
type OptionalField = (typeof OPTIONAL_FIELDS)[number];

/** Lo que una edición puede escribir: solo lo enviado, más `searchText` y `updatedAt`. */
type ContactChanges = Partial<{ [K in OptionalField]: ContactRow[K] }> & {
  name?: string;
  kinds?: string[];
  isFavorite?: boolean;
  archivedAt?: Date | null;
  searchText?: string;
  updatedAt?: Date;
};

const notFound = () => new NotFoundError("Contacto no encontrado");

/** Texto de búsqueda y de orden: nombre y persona de contacto, en minúsculas y sin tildes. */
export function contactSearchText(name: string, contactName: string | null): string {
  return normalizeText(contactName ? `${name} ${contactName}` : name);
}

/** Escapa los comodines de `LIKE` (`%`, `_`) y la propia barra: el texto se busca literal. */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** Sin repetidos, en el orden en que llegaron. */
const uniqueKinds = (kinds: readonly string[]) => [...new Set(kinds)];

/** Borrar es `ownOnly`: por debajo de ADMIN, solo lo que creó uno mismo. */
const canDeleteRow = (ctx: HouseholdContext, row: Pick<ContactRow, "createdByMemberId">) =>
  ctx.can("core.contact.delete") && (roleAtLeast(ctx.member.role, "ADMIN") || row.createdByMemberId === ctx.member.id);

function toContact(ctx: HouseholdContext, row: ContactRow): Contact {
  return {
    id: row.id,
    name: row.name,
    kinds: row.kinds,
    contactName: row.contactName,
    phone: row.phone,
    phoneAlt: row.phoneAlt,
    emergencyPhone: row.emergencyPhone,
    email: row.email,
    website: row.website,
    address: row.address,
    taxId: row.taxId,
    openingHours: row.openingHours,
    notes: row.notes,
    rating: row.rating,
    isFavorite: row.isFavorite,
    archivedAt: instantFromDb(row.archivedAt),
    createdByMemberId: row.createdByMemberId,
    canUpdate: ctx.can("core.contact.update"),
    canDelete: canDeleteRow(ctx, row),
    createdAt: instantFromDb(row.createdAt),
    updatedAt: instantFromDb(row.updatedAt),
  };
}

const refOf = (contactId: string): EntityRef => ({ moduleId: "core", entityType: "contact", entityId: contactId });

/**
 * `contract.core.contacts.list`: por nombre sin distinguir mayúsculas ni tildes (`searchText`,
 * con el `id` de desempate), paginada por cursor. `q` busca una subcadena en el nombre y la
 * persona de contacto; `kind`, los que tienen ese tipo; los archivados, solo si se piden.
 */
export async function listContacts(ctx: HouseholdContext, input: ContactListInput): Promise<Page<Contact>> {
  requirePermission(ctx, "core.contact.read");
  let query = selectContacts(ctx.db);
  if (!input.includeArchived) query = query.where("archivedAt", "is", null);
  const text = input.q === undefined ? "" : normalizeText(input.q);
  if (text.length > 0) query = query.where("searchText", "like", likePattern(text));
  const kind: string | undefined = input.kind;
  if (kind !== undefined) query = query.where((eb) => eb(eb.val(kind), "=", eb.fn.any("kinds")));
  const rows = (await keysetPage(query, {
    table: "core_contact",
    orderBy: [
      { column: "searchText", direction: "asc" },
      { column: "id", direction: "asc" },
    ],
    query: input,
  }).execute()) as ContactRow[];
  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  const page = rows.slice(0, limit);
  return { items: page.map((row) => toContact(ctx, row)), nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}

async function findRow(db: TenantDb, contactId: string, options: { lock?: boolean } = {}): Promise<ContactRow | undefined> {
  const query = selectContacts(db).where("id", "=", contactId);
  return (await (options.lock ? query.forUpdate() : query).executeTakeFirst()) as ContactRow | undefined;
}

/** `contract.core.contacts.get`. Uno de otro hogar responde 404, igual que uno que no existe. */
export async function getContact(ctx: HouseholdContext, contactId: string): Promise<Contact> {
  requirePermission(ctx, "core.contact.read");
  const row = await findRow(ctx.db, contactId);
  if (!row) throw notFound();
  return toContact(ctx, row);
}

/** `contract.core.contacts.create` (RF-NUC-165 a). El esquema ya ha validado tipos, correo y web. */
export async function createContact(ctx: HouseholdContext, input: ContactCreateInput): Promise<Contact> {
  requirePermission(ctx, "core.contact.create");
  const id = createId();
  const optional = Object.fromEntries(OPTIONAL_FIELDS.map((field) => [field, input[field] ?? null])) as { [K in OptionalField]: NonNullable<ContactCreateInput[K]> | null };
  const row = await ctx.db.transaction(async (tx) => {
    const created = (await tx
      .insertInto("core_contact")
      .values({
        id,
        name: input.name,
        kinds: uniqueKinds(input.kinds),
        ...optional,
        isFavorite: input.isFavorite ?? false,
        searchText: contactSearchText(input.name, optional.contactName),
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow()) as ContactRow;
    await emit(ctx, "core.contact.created", { contactId: id }, { tx, ref: refOf(id) });
    return created;
  });
  return toContact(ctx, row);
}

/**
 * `contract.core.contacts.update` (RF-NUC-165 e): escribe SOLO las columnas enviadas, así que
 * dos ediciones simultáneas de campos distintos no se pisan. La fila se bloquea para recalcular
 * `searchText` con el nombre y la persona de contacto que hay de verdad en ese momento.
 * `archived` archiva (conserva la fecha si ya lo estaba) o desarchiva.
 */
export async function updateContact(ctx: HouseholdContext, input: ContactUpdateInput & { contactId: string }): Promise<Contact> {
  requirePermission(ctx, "core.contact.update");
  const row = await ctx.db.transaction(async (tx) => {
    const current = await findRow(tx, input.contactId, { lock: true });
    if (!current) throw notFound();

    const changes: ContactChanges = {};
    if (input.name !== undefined) changes.name = input.name;
    if (input.kinds !== undefined) changes.kinds = uniqueKinds(input.kinds);
    for (const field of OPTIONAL_FIELDS) {
      const value = input[field];
      if (value !== undefined) (changes as Record<OptionalField, unknown>)[field] = value;
    }
    if (input.isFavorite !== undefined) changes.isFavorite = input.isFavorite;
    if (input.archived !== undefined) changes.archivedAt = input.archived ? (current.archivedAt ?? ctx.now) : null;
    if (Object.keys(changes).length === 0) return current;

    if (input.name !== undefined || input.contactName !== undefined) {
      changes.searchText = contactSearchText(input.name ?? current.name, input.contactName === undefined ? current.contactName : input.contactName);
    }
    changes.updatedAt = ctx.now;
    const updated = (await tx.updateTable("core_contact").set(changes).where("id", "=", current.id).returningAll().executeTakeFirstOrThrow()) as ContactRow;
    await emit(ctx, "core.contact.updated", { contactId: current.id }, { tx, ref: refOf(current.id) });
    return updated;
  });
  return toContact(ctx, row);
}

/**
 * `contract.core.contacts.remove` (RF-NUC-166 e). Las claves foráneas de los módulos y de
 * `core_document.issuerContactId` son `ON DELETE SET NULL`: las referencias quedan vacías y las
 * fichas se conservan. Por debajo de ADMIN, solo los propios: uno ajeno que se ve, 403.
 */
export async function removeContact(ctx: HouseholdContext, contactId: string): Promise<ContactRemoveOutput> {
  requirePermission(ctx, "core.contact.delete");
  await ctx.db.transaction(async (tx) => {
    const current = await findRow(tx, contactId, { lock: true });
    if (!current) throw notFound();
    if (!canDeleteRow(ctx, current)) throw new ForbiddenError("Solo puedes borrar los contactos que has añadido tú", { permission: "core.contact.delete" });
    await tx.deleteFrom("core_contact").where("id", "=", current.id).execute();
    await emit(ctx, "core.contact.deleted", { contactId: current.id }, { tx, ref: refOf(current.id) });
  });
  return { id: contactId, removed: true };
}

/** Cuántos usos y qué referencias se piden a cada módulo y a los documentos. */
const USAGE_LIST_LIMIT = 50;

/**
 * `contract.core.contacts.usages` (RF-NUC-166 d, e y g). `totalCount` suma los usos de TODOS
 * los módulos que enlazan contactos (también los desactivados o a los que el miembro no tiene
 * acceso) y los documentos que lo tienen como emisor; los grupos, solo lo que el miembro puede
 * ver, ya resuelto. Un módulo que falla al contar o al listar no rompe la respuesta: lo suyo no
 * sale y `incomplete` es `true`.
 */
export async function contactUsages(ctx: HouseholdContext, contactId: string): Promise<ContactUsages> {
  requirePermission(ctx, "core.contact.read");
  if (!(await findRow(ctx.db, contactId))) throw notFound();
  let incomplete = false;
  const failed = (moduleId: ModuleId | "core", step: "count" | "list", error: unknown) => {
    incomplete = true;
    // Ni el contacto ni sus datos: solo quién ha fallado y en qué paso.
    logger.warn({ moduleId, step, err: error instanceof Error ? error.name : "Error" }, "usos de un contacto incompletos");
  };

  const providers = await Promise.all(
    contactsConfig().usage.map(async ({ moduleId, load }) => {
      try {
        return { moduleId, provider: await load() };
      } catch (error) {
        failed(moduleId, "count", error);
        return null;
      }
    }),
  );
  const loaded = providers.filter((entry) => entry !== null);

  const counts = await Promise.all(
    loaded.map(async ({ moduleId, provider }) => {
      try {
        return await provider.count(ctx, contactId);
      } catch (error) {
        failed(moduleId, "count", error);
        return 0;
      }
    }),
  );
  const documents = await ctx.db
    .selectFrom("core_document")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("issuerContactId", "=", contactId)
    .executeTakeFirstOrThrow();
  const totalCount = counts.reduce((sum, count) => sum + count, 0) + Number(documents.count);

  const listed = await Promise.all(
    loaded
      .filter(({ moduleId }) => ctx.canAccessModule(moduleId))
      .map(async ({ moduleId, provider }) => {
        try {
          const refs = await provider.list(ctx, contactId, { limit: USAGE_LIST_LIMIT });
          return { moduleId, refs: refs.filter((ref) => ref.moduleId === moduleId).slice(0, USAGE_LIST_LIMIT) };
        } catch (error) {
          failed(moduleId, "list", error);
          return { moduleId, refs: [] };
        }
      }),
  );
  const documentRows = await ctx.db
    .selectFrom("core_document")
    .select("id")
    .where("issuerContactId", "=", contactId)
    .orderBy("createdAt", "desc")
    .orderBy("id", "desc")
    .limit(USAGE_LIST_LIMIT)
    .execute();
  const groups: Array<{ moduleId: ModuleId | "core"; refs: EntityRef[] }> = [
    ...listed,
    { moduleId: "core", refs: documentRows.map((document) => ({ moduleId: "core", entityType: "document", entityId: document.id })) },
  ];

  const resolved = await Promise.all(
    groups.map(async ({ moduleId, refs }) => {
      if (refs.length === 0) return { moduleId, items: [] };
      try {
        // Aplica la visibilidad de cada uno: lo que el miembro no puede ver no sale.
        return { moduleId, items: await contactUsageResolver()(ctx, refs) };
      } catch (error) {
        failed(moduleId, "list", error);
        return { moduleId, items: [] };
      }
    }),
  );
  return { totalCount, incomplete, groups: resolved.filter((group) => group.items.length > 0) };
}

/** Para los módulos: los contactos pedidos que existen en el hogar (los archivados también). */
export async function getContacts(ctx: HouseholdContext, ids: readonly string[]): Promise<Map<string, ContactSummary>> {
  const found = new Map<string, ContactSummary>();
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || !ctx.can("core.contact.read")) return found;
  const rows = await ctx.db
    .selectFrom("core_contact")
    .select(["id", "name", "kinds", "phone", "phoneAlt", "emergencyPhone", "archivedAt"])
    .where("id", "in", wanted)
    .execute();
  for (const row of rows) found.set(row.id, { ...row, archivedAt: instantFromDb(row.archivedAt as Date | null) });
  return found;
}

/** Para los módulos, antes de guardar un `<papel>ContactId`: 404 si no es de este hogar. */
export async function assertContact(ctx: HouseholdContext, contactId: string): Promise<void> {
  // `FOR KEY SHARE`: dentro de la transacción del módulo, un borrado simultáneo espera a que su
  // escritura confirme y después vacía la referencia (RF-NUC-166 e). Nunca queda una rota.
  const row = await ctx.db.selectFrom("core_contact").select("id").where("id", "=", contactId).forKeyShare().executeTakeFirst();
  if (!row) throw notFound();
}

/**
 * Resolutor de `core`/`contact` para `resolveEntities` (RF-NUC-164): el nombre y la ruta de su
 * ficha, relativa al hogar. Sin subtítulo: un teléfono o un correo no se enseñan fuera de la
 * agenda. Los archivados también (las fichas los siguen nombrando).
 */
export async function resolveContacts(ctx: HouseholdContext, ids: string[]): Promise<Array<{ id: string; title: string; subtitle?: string; href: string }>> {
  if (ids.length === 0 || !ctx.can("core.contact.read")) return [];
  const rows = await ctx.db.selectFrom("core_contact").select(["id", "name"]).where("id", "in", ids).execute();
  return rows.map((row) => ({ id: row.id, title: row.name, href: `/contacts/${row.id}` }));
}
