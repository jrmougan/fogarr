import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslations } from "use-intl";
import { useDocuments } from "@fogarr/core/client";
import { useVehiclePapers } from "@fogarr/module-vehicles/client/use-papers";
import type { Paper } from "@fogarr/module-vehicles/contract";
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { AttachmentGrid, DocumentList, InternalLink } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { ObligationsSection } from "./obligations-section";
import { actionLinkClass, Loaded, useEnumLabel, useFormat, useHouseholdView, useVehiclesConfig } from "./shared";

/** Un papel: de dónde sale y sus ficheros, que se abren enteros con un toque (RF-VEH-31 a). */
function PaperRow({ household, paper, showOrigin = false }: { household: HouseholdView; paper: Paper; showOrigin?: boolean }) {
  const t = useTranslations();
  const { date } = useFormat();
  const label = useEnumLabel();
  const details = [showOrigin && paper.moduleId === "vehicles" ? label("entity", paper.entityType) : null, paper.date ? date(paper.date) : null].filter(Boolean).join(" · ");
  return (
    <li className="flex flex-col gap-2 border-t border-border pt-2 first:border-t-0 first:pt-0" data-testid="paper" data-entity={paper.entityType}>
      <div>
        <InternalLink href={`/h/${household.id}${paper.path}`} className="inline-flex min-h-11 items-center font-medium break-words hover:underline">
          {paper.title}
        </InternalLink>
        {details ? <p className="text-sm text-muted">{details}</p> : null}
      </div>
      {paper.attachments.length > 0 ? <AttachmentGrid household={household} attachments={paper.attachments} removable={false} /> : <p className="text-sm text-muted">{t("vehicles.papers.noFiles")}</p>}
    </li>
  );
}

/** Los registros con ficheros, por origen, en el orden en que llegan (del más reciente al más antiguo). */
function byOrigin(records: readonly Paper[]): Array<[string, Paper[]]> {
  const groups = new Map<string, Paper[]>();
  for (const paper of records) groups.set(paper.entityType, [...(groups.get(paper.entityType) ?? []), paper]);
  return [...groups];
}

function Papers({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const papers = useVehiclePapers(household.id, vehicleId);
  // La misma consulta que `<DocumentList>`: al añadir o archivar un documento allí, lo fijado se vuelve a leer.
  const { dataUpdatedAt } = useDocuments(household.id, { subjectModule: "vehicles", subjectType: "vehicle", subjectId: vehicleId }, { enabled: can(household, "core.document.read") });
  const seen = useRef(0);
  const { refetch } = papers;
  useEffect(() => {
    if (seen.current > 0 && dataUpdatedAt > seen.current) void refetch();
    seen.current = dataUpdatedAt;
  }, [dataUpdatedAt, refetch]);
  return (
    <Loaded query={papers}>
      {({ pinned, records }) => (
        <>
          {pinned.length > 0 ? (
            <Card title={t("vehicles.papers.pinned")}>
              <ul className="flex flex-col gap-3" data-testid="papers-pinned">
                {pinned.map((paper) => (
                  <PaperRow key={`${paper.entityType}:${paper.entityId}`} household={household} paper={paper} showOrigin />
                ))}
              </ul>
            </Card>
          ) : null}
          {byOrigin(records).map(([entityType, items]) => (
            <Card key={entityType} title={t("vehicles.papers.origin", { origin: label("entity", entityType) })}>
              <ul className="flex flex-col gap-3" data-testid={`papers-${entityType}`}>
                {items.map((paper) => (
                  <PaperRow key={paper.entityId} household={household} paper={paper} />
                ))}
              </ul>
            </Card>
          ))}
        </>
      )}
    </Loaded>
  );
}

/**
 * Pestaña «Papeles» de la ficha (RF-VEH-30 y 31): arriba, lo que hay que tener a mano; el camino a la
 * inspección, el seguro, el impuesto y las multas; los documentos del archivador, y los ficheros de sus registros por origen.
 */
export function PapersTab({ householdId, vehicle }: { householdId: string; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const { date } = useFormat();
  const household = useHouseholdView(householdId);
  const { inspectionName } = useVehiclesConfig(householdId);
  if (!household) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  const params = { householdId, vehicleId: vehicle.id };
  const insurers = vehicle.currentPolicies.map((policy) => policy.insurerContact?.name ?? t("vehicles.insurance.noInsurer"));
  return (
    <div className="flex flex-col gap-4" data-testid="papers-tab">
      <Papers household={household} vehicleId={vehicle.id} />
      {can(household, "core.document.read") ? <DocumentList household={household} subject={{ moduleId: "vehicles", entityType: "vehicle", entityId: vehicle.id }} descriptors={[vehiclesDescriptor]} /> : null}
      {vehicle.hasInspection ? (
        <Card title={inspectionName}>
          <p className="text-sm text-muted">{vehicle.isInspectionExempt ? t("vehicles.inspections.exempt") : vehicle.nextInspectionDate ? t("vehicles.inspections.next", { date: date(vehicle.nextInspectionDate) }) : t("vehicles.inspections.noNext")}</p>
          <Link to="/h/$householdId/vehicles/$vehicleId/inspections" params={params} className={actionLinkClass} data-testid="papers-inspections">
            {t("vehicles.papers.seeInspections")}
          </Link>
        </Card>
      ) : null}
      {vehicle.hasInsurance ? (
        <Card title={t("vehicles.insurance.title")}>
          <p className="text-sm text-muted">{insurers.length > 0 ? insurers.join(" · ") : t("vehicles.papers.noPolicy")}</p>
          <Link to="/h/$householdId/vehicles/$vehicleId/insurance" params={params} className={actionLinkClass} data-testid="papers-insurance">
            {t("vehicles.papers.seeInsurance")}
          </Link>
        </Card>
      ) : null}
      <ObligationsSection household={household} vehicle={vehicle} />
    </div>
  );
}
