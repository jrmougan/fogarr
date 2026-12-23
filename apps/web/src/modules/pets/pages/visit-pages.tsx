import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { usePet, usePets } from "@fogarr/module-pets/client/use-pets";
import type { VetVisitDetail } from "@fogarr/module-pets/client/use-visit-form";
import { useCancelVisit, useRemoveVisit, useUpdateVisit, useVisit } from "@fogarr/module-pets/client/use-visits";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import { ActivityTimeline, CostBadge, documentsLostWith, InternalLink } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, SelectField } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { LinkedFiles } from "../components/files";
import { PetsPage, ReadOnlyNote } from "../components/page";
import { PetScreen } from "../components/pet-screen";
import { actionLinkClass, Badge, ContactLine, DataRow, EmptyState, ErrorNote, Loaded, mayWrite, useEnumLabel, useFormat } from "../components/shared";
import { VisitForm } from "../components/visit-form";
import { WithPlans } from "./health-record-pages";
import type { NewVisitSearch } from "./search";

/** Sin mascota en la URL: se elige entre las de casa; si solo hay una, es esa. */
function ChoosePet({ household, onChoose }: { household: HouseholdView; onChoose(petId: string): void }) {
  const t = useTranslations();
  const pets = usePets(household.id);
  return (
    <Loaded query={pets}>
      {({ items }) =>
        items.length === 0 ? (
          <EmptyState text={t("pets.visits.noPets")} />
        ) : (
          <Card>
            <SelectField label={t("pets.entity.pet")} value="" options={[{ value: "", label: t("pets.visits.choosePet") }, ...items.map((pet) => ({ value: pet.id, label: pet.name }))]} onChange={(event) => event.target.value && onChoose(event.target.value)} data-testid="visit-pet" />
          </Card>
        )
      }
    </Loaded>
  );
}

/** Programar una cita o apuntar una visita ya hecha (flujo B). */
export function VisitNewPage({ household, search, onSaved, onCancel }: { household: HouseholdView; search: NewVisitSearch; onSaved(visit: VetVisitDetail): void; onCancel(petId: string | undefined): void }) {
  const t = useTranslations();
  const [chosen, setChosen] = useState<string | undefined>();
  const pets = usePets(household.id, { enabled: search.pet === undefined });
  const petId = search.pet ?? chosen ?? (pets.data?.items.length === 1 ? pets.data.items[0]?.id : undefined);
  const mode = search.done ? "COMPLETED" : "SCHEDULED";
  const title = t(search.done ? "pets.visits.recordDone" : "pets.visits.plan");
  if (petId === undefined) {
    return (
      <PetsPage household={household} title={title} back="home" testId="visit-new-page">
        <ChoosePet household={household} onChoose={setChosen} />
      </PetsPage>
    );
  }
  return (
    <PetScreen household={household} petId={petId} tab="health" title={title} testId="visit-new-page">
      {(pet) =>
        mayWrite(household, pet, "pets.health.create") ? (
          <WithPlans household={household} pet={pet}>
            {(plans) => (
              <VisitForm
                household={household}
                pet={pet}
                plans={plans}
                mode={mode}
                initial={{ ...(search.date ? { visitDate: search.date } : {}), ...(search.followUp ? { reason: "FOLLOW_UP" as const } : {}), ...(search.plan && plans.some((plan) => plan.id === search.plan) ? { carePlanId: search.plan } : {}) }}
                onSaved={onSaved}
                onCancel={() => onCancel(pet.id)}
              />
            )}
          </WithPlans>
        ) : (
          <ReadOnlyNote />
        )
      }
    </PetScreen>
  );
}

function CancelVisit({ household, visit, onDone }: { household: HouseholdView; visit: VetVisitDetail; onDone(): void }) {
  const t = useTranslations();
  const cancel = useCancelVisit();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} data-testid="visit-cancel">
        {t("pets.visits.cancel")}
      </Button>
      <ConfirmDialog open={open} title={t("pets.visits.cancelTitle")} confirmLabel={t("pets.visits.cancel")} cancelLabel={t("pets.visits.keep")} pending={cancel.isPending} onCancel={() => setOpen(false)} onConfirm={() => cancel.mutate({ householdId: household.id, visitId: visit.id }, { onSuccess: onDone })}>
        <p>{t("pets.visits.cancelHint")}</p>
        <ErrorNote error={cancel.error} />
      </ConfirmDialog>
    </>
  );
}

/** Factura y demás papeles, por separado: solo la factura acompaña al gasto (RF-MAS-110). */
function VisitFiles({ household, visit }: { household: HouseholdView; visit: VetVisitDetail }) {
  const t = useTranslations();
  const update = useUpdateVisit();
  const entity = { refModule: "pets", refType: "vetVisit", refId: visit.id } as const;
  const target = { householdId: household.id, visitId: visit.id };
  return (
    <>
      {can(household, "pets.cost.read") ? (
      <Card title={t("pets.visits.invoice")}>
        <p className="text-sm text-muted">{t("pets.visits.invoiceHint")}</p>
        <LinkedFiles household={household} entity={entity} fileRole="invoice" label={t("pets.visits.addInvoice")} writable={visit.canUpdate} onAdd={(invoiceAttachmentIds) => update.mutateAsync({ ...target, invoiceAttachmentIds })} />
      </Card>
      ) : null}
      <Card title={t("pets.visits.documents")}>
        <p className="text-sm text-muted">{t("pets.visits.documentsHint")}</p>
        <LinkedFiles household={household} entity={entity} fileRole="document" label={t("pets.visits.addDocument")} writable={visit.canUpdate} onAdd={(documentAttachmentIds) => update.mutateAsync({ ...target, documentAttachmentIds })} />
      </Card>
    </>
  );
}

function VisitRecords({ household, pet, visit }: { household: HouseholdView; pet: PetDetail; visit: VetVisitDetail }) {
  const t = useTranslations();
  const { date } = useFormat(household);
  const params = { householdId: household.id, petId: pet.id };
  const canAdd = visit.status === "COMPLETED" && mayWrite(household, pet, "pets.health.create");
  if (visit.records.length === 0 && !canAdd) return null;
  return (
    <Card title={t("pets.visits.records")}>
      {visit.records.length > 0 ? (
        <ul data-testid="visit-records">
          {visit.records.map((record) => (
            <li key={`${record.kind}:${record.id}`} className="text-sm">
              <InternalLink href={`/h/${household.id}${record.path}`} className="inline-flex min-h-11 items-center font-medium hover:underline">
                {record.title} · {date(record.date)}
              </InternalLink>
            </li>
          ))}
        </ul>
      ) : null}
      {canAdd ? (
        <div className="flex flex-wrap gap-x-4">
          <Link to="/h/$householdId/pets/$petId/vaccinations/new" params={params} search={{ visit: visit.id }} className={actionLinkClass} data-testid="visit-add-vaccination">
            + {t("pets.vaccinations.short")}
          </Link>
          <Link to="/h/$householdId/pets/$petId/dewormings/new" params={params} search={{ visit: visit.id }} className={actionLinkClass} data-testid="visit-add-deworming">
            + {t("pets.dewormings.short")}
          </Link>
          <Link to="/h/$householdId/pets/medications/new" params={{ householdId: household.id }} search={{ pet: pet.id, visit: visit.id }} className={actionLinkClass} data-testid="visit-add-medication">
            + {t("pets.entity.medication")}
          </Link>
        </div>
      ) : null}
    </Card>
  );
}

interface VisitDetailProps {
  household: HouseholdView;
  onSaved(visit: VetVisitDetail): void;
  onClose(petId: string): void;
}

function Detail({ household, pet, visit, onSaved, onClose }: VisitDetailProps & { pet: PetDetail; visit: VetVisitDetail }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, day, dateTime, weight } = useFormat(household);
  const [form, setForm] = useState<"edit" | "complete" | null>(null);
  const remove = useRemoveVisit();
  const scheduled = visit.status === "SCHEDULED";
  if (form) {
    return (
      <WithPlans household={household} pet={pet}>
        {(plans) => <VisitForm household={household} pet={pet} plans={plans} visit={visit} mode={form === "complete" || !scheduled ? "COMPLETED" : "SCHEDULED"} completing={form === "complete"} onSaved={onSaved} onCancel={() => setForm(null)} />}
      </WithPlans>
    );
  }
  return (
    <>
      <Card>
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{visit.startsAt ? dateTime(visit.startsAt) : day(visit.visitDate)}</span>
          <Badge tone={scheduled ? "primary" : "muted"} data-testid="visit-status">
            {label("visitStatus", visit.status)}
          </Badge>
        </p>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("pets.visits.reason")}>{[label("visitReason", visit.reason), visit.reasonText].filter(Boolean).join(" · ")}</DataRow>
          <DataRow label={t("pets.visits.clinic")}>{visit.contact ? <ContactLine household={household} contact={visit.contact} /> : null}</DataRow>
          <DataRow label={t("pets.visits.vetName")}>{visit.vetName}</DataRow>
          <DataRow label={t("pets.visits.diagnosis")}>{visit.diagnosis}</DataRow>
          <DataRow label={t("pets.visits.weight")}>{visit.weightGrams === null ? null : weight(visit.weightGrams)}</DataRow>
          <DataRow label={t("pets.carePlans.fulfills")}>{visit.carePlanName}</DataRow>
          <DataRow label={t("pets.visits.followUpDate")}>{visit.followUpDate ? date(visit.followUpDate) : null}</DataRow>
          <DataRow label={t("pets.common.notes")}>{visit.notes}</DataRow>
        </dl>
        {visit.cost ? <CostBadge householdId={household.id} cost={visit.cost} /> : null}
        {visit.followUpDate && mayWrite(household, pet, "pets.health.create") ? (
          <Link to="/h/$householdId/pets/visits/new" params={{ householdId: household.id }} search={{ pet: pet.id, date: visit.followUpDate, followUp: true }} className={actionLinkClass} data-testid="visit-follow-up">
            {t("pets.visits.planFollowUp")}
          </Link>
        ) : null}
      </Card>
      {visit.canUpdate ? (
        <div className="flex flex-wrap gap-2">
          {scheduled ? (
            <Button onClick={() => setForm("complete")} data-testid="visit-complete">
              {t("pets.visits.markDone")}
            </Button>
          ) : null}
          {visit.status === "CANCELLED" ? null : (
            <Button variant="secondary" onClick={() => setForm("edit")} data-testid="record-edit">
              {t("pets.common.edit")}
            </Button>
          )}
          {scheduled ? <CancelVisit household={household} visit={visit} onDone={() => onClose(pet.id)} /> : null}
        </div>
      ) : null}
      <VisitRecords household={household} pet={pet} visit={visit} />
      {visit.status === "COMPLETED" ? <VisitFiles household={household} visit={visit} /> : null}
      <ActivityTimeline household={household} entity={{ moduleId: "pets", entityType: "vetVisit", entityId: visit.id }} />
      {visit.canDelete ? (
        <RemoveRecord
          title={t("pets.visits.removeTitle")}
          description={t("pets.visits.removeHint")}
          linked={visit.cost?.status === "LINKED"}
          documentCount={visit.documentCount}
          expenseDocumentCount={documentsLostWith(visit.cost)}
          pending={remove.isPending}
          error={remove.error}
          onRemove={(options) => remove.mutate({ householdId: household.id, visitId: visit.id, ...options }, { onSuccess: () => onClose(pet.id) })}
        />
      ) : null}
    </>
  );
}

/** Ficha de una visita: completarla, cancelarla, editarla, sus papeles y su coste (RF-MAS-50 a 52). */
export function VisitPage({ visitId, ...props }: VisitDetailProps & { visitId: string }) {
  const { household } = props;
  const t = useTranslations();
  const visit = useVisit(household.id, visitId);
  const petId = visit.data?.petId;
  const pet = usePet(household.id, petId ?? "", { enabled: petId !== undefined });
  return (
    <PetsPage household={household} title={t("pets.entity.vetVisit")} back={petId ? { petId, name: visit.data?.petName, tab: "health" } : "home"} testId="visit-page">
      <Loaded query={visit} notFound={t("pets.common.recordMissing")}>
        {(data) => (
          <Loaded query={pet} notFound={t("pets.common.missing")}>
            {(owner) => <Detail {...props} pet={owner} visit={data} />}
          </Loaded>
        )}
      </Loaded>
    </PetsPage>
  );
}
