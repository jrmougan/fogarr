import { isCurrentPolicy } from "@fogarr/module-vehicles/domain/obligations";
import type { Attachment } from "@fogarr/core/contract";
import { entityRefKey, type EntityRef } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { listForMany } from "@/core/attachments";
import { listDocumentsFor } from "@/core/documents";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { inBatches } from "./batches";
import { contactRefs, readVehicle, refOf, todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { readSettings } from "./read-settings";
import { PATHS } from "./resolvers";

type Paper = Out["papers"]["get"]["records"][number];

/** Lo que se lleva en la guantera, y en ese orden. */
const PINNED_KINDS = ["vehicles.registrationCertificate", "vehicles.technicalSheet", "policy"];

interface Filed {
  ref: EntityRef;
  title: string;
  date: PlainDate | null;
  path: string;
  /** La póliza que cubre hoy. */
  current?: boolean;
}

/**
 * Vista «Papeles» (RF-VEH-31): los documentos del vehículo que el miembro puede leer, según el archivador
 * del núcleo, y los ficheros de sus intervenciones, inspecciones, pólizas, impuestos y multas. Cada papel
 * sale una sola vez: lo fijado no se repite abajo.
 */
export async function getPapers(ctx: HouseholdContext, input: In["papers"]["get"], t: Translate): Promise<Out["papers"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const { id: vehicleId } = await readVehicle(ctx, input.vehicleId);
  const { db } = ctx;
  const today = todayOf(ctx);
  const [documents, services, inspections, policies, taxes, fines, { countryProfile }] = await Promise.all([
    listDocumentsFor(ctx, refOf("vehicle", vehicleId)),
    db.selectFrom("vehicles_service_record").select(["id", "title", "serviceDate as date"]).where("vehicleId", "=", vehicleId).execute(),
    db.selectFrom("vehicles_inspection").select(["id", "inspectionDate as date"]).where("vehicleId", "=", vehicleId).execute(),
    db.selectFrom("vehicles_insurance_policy").select(["id", "startDate", "endDate", "insurerContactId"]).where("vehicleId", "=", vehicleId).execute(),
    db.selectFrom("vehicles_tax_payment").select(["id", "year", "dueDate", "paidOn"]).where("vehicleId", "=", vehicleId).execute(),
    db.selectFrom("vehicles_fine").select(["id", "offenseDate as date"]).where("vehicleId", "=", vehicleId).execute(),
    readSettings(db),
  ]);
  const contact = await contactRefs(ctx, policies.map((policy) => policy.insurerContactId));
  const policyTitle = (contactId: string | null) => [t("vehicles.entity.insurancePolicy"), contact(contactId)?.name].filter(Boolean).join(" · ");
  const records: Filed[] = [
    ...services.map((row) => ({ ref: refOf("serviceRecord", row.id), title: row.title, date: row.date, path: PATHS.serviceRecord(vehicleId, row.id) })),
    ...inspections.map((row) => ({ ref: refOf("inspection", row.id), title: t(`vehicles.profile.${countryProfile}.inspectionName`), date: row.date, path: PATHS.inspection(vehicleId, row.id) })),
    ...policies.map((row) => ({ ref: refOf("insurancePolicy", row.id), title: policyTitle(row.insurerContactId), date: row.startDate, path: PATHS.insurancePolicy(vehicleId, row.id), current: isCurrentPolicy(row, today) })),
    ...taxes.map((row) => ({ ref: refOf("taxPayment", row.id), title: t(`vehicles.due.taxOf.${countryProfile}`, { year: String(row.year) }), date: row.paidOn ?? row.dueDate, path: PATHS.taxPayment(vehicleId, row.id) })),
    ...fines.map((row) => ({ ref: refOf("fine", row.id), title: t("vehicles.entity.fine"), date: row.date, path: PATHS.fine(vehicleId, row.id) })),
  ];
  const files = new Map<string, Attachment[]>((await inBatches(records.map((record) => record.ref), (refs) => listForMany(ctx, refs))).flatMap((found) => [...found]));
  const withFiles = records
    .map(({ ref, title, date, path, current }) => ({ current: current === true, paper: { ...ref, title, date, path, attachments: files.get(entityRefKey(ref)) ?? [] } satisfies Paper }))
    .filter(({ paper }) => paper.attachments.length > 0)
    .sort((a, b) => ((a.paper.date ?? "") !== (b.paper.date ?? "") ? ((a.paper.date ?? "") < (b.paper.date ?? "") ? 1 : -1) : a.paper.entityId < b.paper.entityId ? 1 : -1));

  // Una póliza caducada del archivador no es la vigente.
  const isPinned = ({ kind, expiresOn }: { kind: string; expiresOn: string | null }) => PINNED_KINDS.includes(kind) && (kind !== "policy" || expiresOn === null || expiresOn >= today);
  const toPaper = (document: (typeof documents)[number]): Paper => ({
    moduleId: "core",
    entityType: "document",
    entityId: document.id,
    title: document.title,
    date: document.issuedOn ?? document.createdAt.slice(0, 10),
    path: `/documents?open=${document.id}`,
    attachments: document.attachments,
  });
  return {
    pinned: [
      ...documents
        .filter(isPinned)
        .sort((a, b) => PINNED_KINDS.indexOf(a.kind) - PINNED_KINDS.indexOf(b.kind))
        .map(toPaper),
      ...withFiles.filter((item) => item.current).map((item) => item.paper),
    ],
    documents: documents.filter((document) => !isPinned(document)).map(toPaper),
    records: withFiles.filter((item) => !item.current).map((item) => item.paper),
  };
}
