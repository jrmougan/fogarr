import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import type { ServiceRecordDetail } from "@fogarr/module-pets/client/use-service-form";
import { useCancelServiceRecord, useRemoveServiceRecord, useServiceRecord, useServiceRecords, useUpdateServiceRecord } from "@fogarr/module-pets/client/use-services";
import type { ServiceRecord } from "@fogarr/module-pets/domain/types";
import { CostBadge, documentsLostWith, ExpenseDocumentsNotice, useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, CheckboxField, ConfirmDialog, Icon } from "@/ui";
import { RemoveRecord } from "./cost";
import { LinkedFiles } from "./files";
import { SavedNotice } from "./saved-notice";
import { ServiceForm, type ServiceOwner } from "./service-form";
import { actionLinkClass, Badge, ContactLine, DataRow, ErrorNote, Loaded, PagedList, useEnumLabel, useFormat } from "./shared";

const scrollToDetail = (element: HTMLElement | null) => element?.scrollIntoView?.({ block: "nearest" });

/** «3 mar 2027» o, si dura varios días, «3 mar 2027 – 8 mar 2027». */
function useDatesText(household: HouseholdView): (record: Pick<ServiceRecord, "startDate" | "endDate">) => string {
  const { date } = useFormat(household);
  return ({ startDate, endDate }) => (endDate && endDate !== startDate ? `${date(startDate)} – ${date(endDate)}` : date(startDate));
}

/** «Reservado» o «Cancelada», si no es algo ya hecho. */
function BookingBadge({ household, record }: { household: HouseholdView; record: Pick<ServiceRecord, "startDate" | "cancelledOn"> }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  if (record.cancelledOn !== null) return <Badge data-testid="service-cancelled">{t("pets.services.cancelled")}</Badge>;
  return record.startDate > today ? <Badge data-testid="service-booked">{t("pets.services.booked")}</Badge> : null;
}

/** «Cancelar la reserva»: el gasto de lo ya pagado se conserva salvo que se diga que lo han devuelto. */
function CancelBooking({ household, record }: { household: HouseholdView; record: ServiceRecordDetail }) {
  const t = useTranslations();
  const cancel = useCancelServiceRecord();
  const [open, setOpen] = useState(false);
  const [refunded, setRefunded] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} data-testid="service-cancel">
        {t("pets.services.cancel")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("pets.services.cancelTitle", { title: record.title })}
        confirmLabel={t("pets.services.cancel")}
        cancelLabel={t("pets.services.cancelKeep")}
        pending={cancel.isPending}
        onConfirm={() => cancel.mutate({ householdId: household.id, serviceRecordId: record.id, ...(record.cost ? { refunded } : {}) }, { onSuccess: () => setOpen(false) })}
        onCancel={() => setOpen(false)}
      >
        <p>{t("pets.services.cancelBody")}</p>
        {record.cost ? <CheckboxField label={t("pets.services.refunded")} description={t("pets.services.refundedHint")} checked={refunded} onChange={(event) => setRefunded(event.target.checked)} data-testid="service-refunded" /> : null}
        {refunded && record.cost?.status === "LINKED" ? <ExpenseDocumentsNotice count={documentsLostWith(record.cost)} /> : null}
        <ErrorNote error={cancel.error} />
      </ConfirmDialog>
    </>
  );
}

function Detail({ household, owner, record, onEdit, onClose }: { household: HouseholdView; owner: ServiceOwner; record: ServiceRecordDetail; onEdit(): void; onClose(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const datesText = useDatesText(household);
  const update = useUpdateServiceRecord();
  const remove = useRemoveServiceRecord();
  const target = { householdId: household.id, serviceRecordId: record.id };
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <strong className="break-words">{record.title}</strong>
        <Badge>{label("serviceKind", record.kind)}</Badge>
        <BookingBadge household={household} record={record} />
      </p>
      <dl className="flex flex-col gap-2">
        <DataRow label={t("pets.common.date")}>{datesText(record)}</DataRow>
        <DataRow label={t("pets.services.cancelledOn")}>{record.cancelledOn ? datesText({ startDate: record.cancelledOn, endDate: null }) : null}</DataRow>
        <DataRow label={t("pets.services.contact")}>{record.contact ? <ContactLine household={household} contact={record.contact} /> : null}</DataRow>
        <DataRow label={t("pets.common.notes")}>{record.notes}</DataRow>
      </dl>
      {record.cost ? <CostBadge householdId={household.id} cost={record.cost} /> : null}
      {record.policyId && !("policy" in owner) && can(household, "pets.insurance.read") ? (
        <Link to="/h/$householdId/pets/insurance" params={{ householdId: household.id }} search={{ policy: record.policyId }} className={actionLinkClass}>
          {t("pets.insurance.seePolicy")}
        </Link>
      ) : null}
      <h3 className="text-sm font-medium">{t("pets.services.receipt")}</h3>
      <LinkedFiles household={household} entity={{ refModule: "pets", refType: "serviceRecord", refId: record.id }} fileRole="receipt" label={t("pets.services.addReceipt")} writable={record.canUpdate} onAdd={(receiptAttachmentIds) => update.mutateAsync({ ...target, receiptAttachmentIds })} />
      <div className="flex flex-wrap gap-2">
        {record.canUpdate ? (
          <Button variant="secondary" onClick={onEdit} data-testid="service-edit">
            {t("pets.common.edit")}
          </Button>
        ) : null}
        {record.canCancel ? <CancelBooking household={household} record={record} /> : null}
        {record.canDelete ? <RemoveRecord title={t("pets.services.removeTitle", { title: record.title })} linked={record.cost?.status === "LINKED"} documentCount={record.documentCount} expenseDocumentCount={documentsLostWith(record.cost)} pending={remove.isPending} error={remove.error} onRemove={(options) => remove.mutate({ ...target, ...options }, { onSuccess: onClose })} /> : null}
        <Button variant="ghost" onClick={onClose} data-testid="service-close">
          {t("pets.services.close")}
        </Button>
      </div>
    </>
  );
}

/** El servicio abierto (`?record=`), destacado sobre la lista. */
function OpenRecord({ household, owner, recordId, onSaved, onClose }: { household: HouseholdView; owner: ServiceOwner; recordId: string; onSaved(saved: ServiceRecordDetail): void; onClose(): void }) {
  const t = useTranslations();
  const [editing, setEditing] = useState(false);
  const record = useServiceRecord(household.id, recordId);
  return (
    <div ref={scrollToDetail} className="flex flex-col gap-3 rounded-card border-2 border-primary bg-surface p-4" data-testid="service-detail">
      <Loaded query={record} notFound={t("pets.common.recordMissing")}>
        {(data) =>
          editing ? (
            <ServiceForm
              household={household}
              owner={owner}
              record={data}
              onCancel={() => setEditing(false)}
              onSaved={(saved) => {
                setEditing(false);
                onSaved(saved);
              }}
            />
          ) : (
            <Detail household={household} owner={owner} record={data} onEdit={() => setEditing(true)} onClose={onClose} />
          )
        }
      </Loaded>
    </div>
  );
}

/** Servicios y otros gastos de una mascota (RF-MAS-112) o los pagos de una póliza (RF-MAS-72). */
export function ServicesSection({ household, owner, canAdd, record, onRecord }: { household: HouseholdView; owner: ServiceOwner; canAdd: boolean; record?: string | undefined; onRecord(recordId: string | undefined): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const datesText = useDatesText(household);
  const paying = "policy" in owner;
  const list = useServiceRecords(household.id, "policy" in owner ? { policyId: owner.policy.id } : owner);
  const items = (list.data?.pages ?? []).flatMap((page) => page.items);
  const [adding, setAdding] = useState(false);
  // Por qué el coste no llegó a Gastos solo lo dice la respuesta de la escritura.
  const [saved, setSaved] = useState<{ reason?: string } | null>(null);
  const open = (recordId: string | undefined) => {
    setSaved(null);
    onRecord(recordId);
  };
  const onSaved = ({ cost }: ServiceRecordDetail) => {
    setAdding(false);
    setSaved(cost?.warning && cost.status !== "LINKED" ? { reason: cost.warning.reason } : {});
  };
  return (
    <section className="flex flex-col gap-2" data-testid="services">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t(paying ? "pets.insurance.payments" : "pets.services.title")}</h2>
        {canAdd && !adding ? (
          <Button
            variant="secondary"
            onClick={() => {
              open(undefined);
              setAdding(true);
            }}
            data-testid="service-new"
          >
            <Icon name="Plus" />
            {t(paying ? "pets.insurance.pay" : "pets.services.add")}
          </Button>
        ) : null}
      </header>
      {saved ? <SavedNotice reason={saved.reason} /> : null}
      {adding ? <ServiceForm household={household} owner={owner} onSaved={onSaved} onCancel={() => setAdding(false)} /> : null}
      {record && !adding ? <OpenRecord key={record} household={household} owner={owner} recordId={record} onSaved={onSaved} onClose={() => open(undefined)} /> : null}
      <PagedList query={list} isEmpty={items.length === 0} empty={<p className="text-sm text-muted" data-testid="services-empty">{t(paying ? "pets.insurance.noPayments" : "pets.services.empty")}</p>}>
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-expanded={item.id === record}
                onClick={() => {
                  setAdding(false);
                  open(item.id === record ? undefined : item.id);
                }}
                className="flex min-h-11 w-full flex-col rounded-card border border-border bg-surface p-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-primary aria-expanded:border-primary"
                data-testid="service-row"
              >
                <span className="flex flex-wrap items-center gap-2 font-medium break-words">
                  {item.title}
                  <BookingBadge household={household} record={item} />
                </span>
                <span className="text-muted">{[datesText(item), item.title === label("serviceKind", item.kind) ? null : label("serviceKind", item.kind)].filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          ))}
        </ul>
      </PagedList>
    </section>
  );
}
