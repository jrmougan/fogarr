import { normalizeText } from "@fogarr/core/lib/text";
import { normalizePlate } from "@fogarr/module-vehicles/domain/plate";
import type { SearchHit, SearchProvider } from "@/core/kernel";
import { matchesSearch, startsWithRank } from "@/core/search";

// Búsqueda del módulo (apartado 8.5): vehículos por nombre, matrícula, marca y modelo, e
// intervenciones por título. Como el garaje, sin los vehículos archivados ni sus intervenciones.

export const vehiclesSearch: SearchProvider = {
  entities: {
    vehicle: "searched",
    serviceRecord: "searched",
    odometer: { omitted: "es el propio vehículo, que ya se encuentra" },
    refuel: { omitted: "no tiene título: es una fecha, unos litros y un importe" },
    servicePlan: { omitted: "su próxima vez es un recordatorio, que ya encuentra el núcleo" },
    inspection: { omitted: "no tiene título; la próxima es un recordatorio, que ya encuentra el núcleo" },
    insurancePolicy: { omitted: "se llega desde el vehículo; la aseguradora es un contacto y la encuentra el núcleo" },
    issue: { omitted: "se consulta en la ficha de su vehículo, que ya se encuentra" },
    taxPayment: { omitted: "no tiene título: es un año y un importe" },
    fine: { omitted: "dato delicado: solo se ve en la ficha del vehículo" },
    otherCost: { omitted: "es ante todo un importe; se consulta en la ficha del vehículo" },
  },

  async search(ctx, query, limit) {
    if (!ctx.can("vehicles.vehicle.read")) return [];
    // Se guarda sin separadores: «1234 ABC», «1234-ABC» y «1234ABC» encuentran la misma.
    const plate = normalizePlate(query.text)?.toLowerCase();
    const vehicles = await ctx.db
      .selectFrom("vehicles_vehicle")
      .select(["id", "name", "make", "model", "plate"])
      .where("archivedAt", "is", null)
      .where((eb) =>
        eb.or([
          matchesSearch(eb, { raw: ["name", "plate", "make", "model"] }, query),
          ...(plate ? [matchesSearch(eb, { raw: ["plate"] }, { text: plate, words: [plate] })] : []),
        ]),
      )
      .orderBy((eb) => startsWithRank(eb, "name", query))
      .orderBy("name")
      .orderBy("id")
      .limit(limit)
      .execute();
    const records = await ctx.db
      .selectFrom("vehicles_service_record")
      .innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_service_record.vehicleId")
      .select(["vehicles_service_record.id", "vehicles_service_record.title", "vehicles_vehicle.name as vehicleName"])
      .where("vehicles_vehicle.archivedAt", "is", null)
      .where((eb) => matchesSearch(eb, { raw: ["vehicles_service_record.title"] }, query))
      .orderBy((eb) => startsWithRank(eb, "vehicles_service_record.title", query))
      .orderBy("vehicles_service_record.serviceDate", "desc")
      .orderBy("vehicles_service_record.id")
      .limit(limit)
      .execute();
    const hits: SearchHit[] = [
      ...vehicles.map((row) => {
        const subtitle = [[row.make, row.model].filter(Boolean).join(" "), row.plate].filter(Boolean).join(" · ");
        return { ref: { moduleId: "vehicles", entityType: "vehicle", entityId: row.id } as const, title: row.name, ...(subtitle ? { subtitle } : {}) };
      }),
      ...records.map((row) => ({ ref: { moduleId: "vehicles", entityType: "serviceRecord", entityId: row.id } as const, title: row.title, subtitle: row.vehicleName })),
    ];
    // Lo que empieza por lo buscado, delante, sea vehículo o intervención (`sort` conserva el resto del orden).
    const rank = (hit: SearchHit) => Number(!normalizeText(hit.title).startsWith(query.text));
    return hits.sort((a, b) => rank(a) - rank(b)).slice(0, limit);
  },
  // Sin `moreHref`: el garaje no tiene buscador.
};
