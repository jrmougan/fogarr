import type { EntityRef } from "@fogarr/core/kernel";
import { searchDocuments } from "@/core/documents";
import type { HouseholdContext, SearchHit, SearchQuery } from "@/core/kernel";
import { searchReminders } from "@/core/reminders";
import { matchesSearch, startsWithRank, textMatches } from "@/core/text-search";

// Lo que el núcleo busca en lo suyo (RF-NUC-120): miembros, contactos, documentos (con los
// ficheros de las entidades que el archivador enseña) y recordatorios pendientes. Cada fuente
// aplica EL MISMO filtro que su pantalla: no hay aquí ninguna regla de visibilidad propia.

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Un resultado del núcleo. Con `href` ya viene resuelto (un recordatorio no es una entidad). */
export type CoreHit = SearchHit & { icon?: string; href?: string };

export interface CoreSource {
  /** `id` del grupo en la respuesta. */
  id: string;
  labelKey: string;
  icon: string;
  permission: string;
  search(ctx: HouseholdContext, query: SearchQuery, limit: number, options: { translate: Translate }): Promise<CoreHit[]>;
  moreHref?(text: string): string;
}

const coreRef = (entityType: string, entityId: string): EntityRef => ({ moduleId: "core", entityType, entityId });

export const CORE_SOURCES: readonly CoreSource[] = [
  {
    id: "core.members",
    labelKey: "core.search.group.members",
    icon: "Users",
    permission: "core.household.read",
    async search(ctx, query, limit) {
      const rows = await ctx.db
        .selectFrom("core_member")
        .select(["id", "displayName"])
        .where("status", "=", "ACTIVE")
        .where((eb) => matchesSearch(eb, { raw: ["displayName"] }, query))
        .orderBy((eb) => startsWithRank(eb, "displayName", query))
        .orderBy("displayName")
        .orderBy("id")
        .limit(limit)
        .execute();
      return rows.map((row) => ({ ref: coreRef("member", row.id), title: row.displayName }));
    },
  },
  {
    id: "core.contacts",
    labelKey: "core.search.group.contacts",
    icon: "Contact",
    permission: "core.contact.read",
    // Ni teléfonos ni correos: no se buscan ni se enseñan fuera de la agenda (como `resolveContacts`).
    async search(ctx, query, limit) {
      const rows = await ctx.db
        .selectFrom("core_contact")
        .select(["id", "name"])
        .where("archivedAt", "is", null)
        .where((eb) => matchesSearch(eb, { stored: ["searchText"] }, query))
        .orderBy((eb) => startsWithRank(eb, "name", query))
        .orderBy("searchText")
        .orderBy("id")
        .limit(limit)
        .execute();
      return rows.map((row) => ({ ref: coreRef("contact", row.id), title: row.name }));
    },
    moreHref: (text) => `/contacts?q=${encodeURIComponent(text)}`,
  },
  {
    id: "core.documents",
    labelKey: "core.search.group.documents",
    icon: "FileText",
    permission: "core.document.read",
    search: (ctx, query, limit) => searchDocuments(ctx, (value) => textMatches(value, query), limit),
    moreHref: (text) => `/documents?q=${encodeURIComponent(text)}`,
  },
  {
    id: "core.reminders",
    labelKey: "core.search.group.reminders",
    icon: "Bell",
    permission: "core.calendar.read",
    async search(ctx, query, limit, options) {
      const found = await searchReminders(ctx, (title) => textMatches(title, query), limit, options);
      return found.map((item) => ({ ref: coreRef("reminder", item.id), title: item.title, icon: "Bell", href: item.path }));
    },
  },
];
