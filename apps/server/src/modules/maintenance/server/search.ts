import { normalizeText } from "@fogarr/core/lib/text";
import { UNRESOLVED_ISSUE_STATUSES } from "@fogarr/module-maintenance/domain/issues";
import type { SearchHit, SearchProvider } from "@/core/kernel";
import { matchesSearch, startsWithRank } from "@/core/search";

// Búsqueda del módulo (RF-MAN-51, apartado 8.7): elementos, contratos e incidencias, los mismos que
// enseña por defecto cada listado: sin elementos retirados, contratos terminados, incidencias
// cerradas ni nada de una vivienda archivada.

const hit = (entityType: string, entityId: string, title: string, subtitle: string): SearchHit => ({ ref: { moduleId: "maintenance", entityType, entityId }, title, subtitle });

export const maintenanceSearch: SearchProvider = {
  entities: {
    asset: "searched",
    contract: "searched",
    issue: "searched",
    property: { omitted: "son una o dos y están siempre a la vista en el módulo" },
    warranty: { omitted: "se consulta en la ficha de su elemento, que ya se encuentra" },
    task: { omitted: "su próxima vez es un recordatorio, que ya encuentra el núcleo" },
    chore: { omitted: "es una serie de recordatorios, que ya encuentra el núcleo" },
    intervention: { omitted: "se llega desde el elemento o el contacto, que ya se encuentran" },
    contractBill: { omitted: "no tiene título: es una fecha y un importe de su contrato" },
  },

  async search(ctx, query, limit) {
    const hits: SearchHit[] = [];
    if (ctx.can("maintenance.asset.read")) {
      const rows = await ctx.db
        .selectFrom("maintenance_asset")
        .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_asset.propertyId")
        .select(["maintenance_asset.id", "maintenance_asset.name", "maintenance_asset.brand", "maintenance_asset.model", "maintenance_property.name as propertyName"])
        .where("maintenance_asset.status", "<>", "RETIRED")
        .where("maintenance_property.archivedAt", "is", null)
        // `searchText`: nombre, marca, modelo y número de serie, ya normalizados.
        .where((eb) => matchesSearch(eb, { stored: ["maintenance_asset.searchText"] }, query))
        .orderBy((eb) => startsWithRank(eb, "maintenance_asset.name", query))
        .orderBy("maintenance_asset.searchText")
        .orderBy("maintenance_asset.id")
        .limit(limit)
        .execute();
      // Con la marca y el modelo se entiende por qué «bosch» encuentra «Lavadora».
      for (const row of rows) hits.push(hit("asset", row.id, row.name, [[row.brand, row.model].filter(Boolean).join(" "), row.propertyName].filter(Boolean).join(" · ")));
    }
    if (ctx.can("maintenance.contract.read")) {
      // La compañía es un contacto: sin permiso para verlos, ni se busca por ella ni se nombra.
      const seesContacts = ctx.can("core.contact.read");
      const rows = await ctx.db
        .selectFrom("maintenance_contract")
        .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_contract.propertyId")
        .leftJoin("core_contact", "core_contact.id", "maintenance_contract.contactId")
        .select(["maintenance_contract.id", "maintenance_contract.name", "core_contact.name as companyName", "maintenance_property.name as propertyName"])
        .where("maintenance_contract.status", "=", "ACTIVE")
        .where("maintenance_property.archivedAt", "is", null)
        .where((eb) => matchesSearch(eb, { raw: ["maintenance_contract.name", "maintenance_contract.contractNumber", ...(seesContacts ? (["core_contact.name"] as const) : [])] }, query))
        .orderBy((eb) => startsWithRank(eb, "maintenance_contract.name", query))
        .orderBy("maintenance_contract.name")
        .orderBy("maintenance_contract.id")
        .limit(limit)
        .execute();
      for (const row of rows) hits.push(hit("contract", row.id, row.name, (seesContacts ? row.companyName : null) ?? row.propertyName));
    }
    if (ctx.can("maintenance.issue.read")) {
      const rows = await ctx.db
        .selectFrom("maintenance_issue")
        .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_issue.propertyId")
        .leftJoin("maintenance_asset", "maintenance_asset.id", "maintenance_issue.assetId")
        .select(["maintenance_issue.id", "maintenance_issue.title", "maintenance_property.name as propertyName", "maintenance_asset.name as assetName"])
        .where("maintenance_issue.status", "in", [...UNRESOLVED_ISSUE_STATUSES])
        .where("maintenance_property.archivedAt", "is", null)
        .where((eb) => matchesSearch(eb, { raw: ["maintenance_issue.title"] }, query))
        .orderBy((eb) => startsWithRank(eb, "maintenance_issue.title", query))
        .orderBy("maintenance_issue.createdAt", "desc")
        .orderBy("maintenance_issue.id")
        .limit(limit)
        .execute();
      for (const row of rows) hits.push(hit("issue", row.id, row.title, row.assetName ?? row.propertyName));
    }
    // Lo que empieza por lo buscado, delante, sea del tipo que sea (`sort` conserva el resto del orden).
    const rank = (item: SearchHit) => Number(!normalizeText(item.title).startsWith(query.text));
    return hits.sort((a, b) => rank(a) - rank(b)).slice(0, limit);
  },
  // Sin `moreHref`: `/maintenance/assets?q=` dejaría fuera los contratos y las incidencias.
};
