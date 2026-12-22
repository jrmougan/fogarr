import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useFine, useFines, usePayFine, useRemoveFine, useUpdateFine } from "@fogarr/module-vehicles/client/use-fines";
import type { FineDetail } from "@fogarr/module-vehicles/contract";
import { fineAmountOn } from "@fogarr/module-vehicles/domain/fines";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { CostBadge, useToday, documentsLostWith } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { LinkedFiles } from "../components/files";
import { FineForm } from "../components/fine-form";
import { FineRow, FineStatusBadge, useReducedText } from "../components/fine-row";
import { PaymentForm } from "../components/payment-form";
import { ReopenPayment } from "../components/reopen-payment";
import { costWithNotice, keepNotice, SavedWarnings, useSavedNotice, type Notice } from "../components/saved-notice";
import { DataRow, EmptyState, ErrorNote, Loaded, mayWrite, PagedList, useCurrency, useFormat, useMemberName, useVehiclesConfig } from "../components/shared";
import { VehicleScreen, Writable } from "../components/vehicle-screen";

/** Multas de un vehículo, la más reciente primero (RF-VEH-27). */
export function FinesPage({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  const fines = useFines(household.id, vehicleId);
  const items = (fines.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <VehicleScreen
      household={household}
      vehicleId={vehicleId}
      tab="papers"
      title={t("vehicles.fines.title")}
      testId="fines-page"
      action={(vehicle) =>
        mayWrite(household, vehicle, "vehicles.record.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/vehicles/$vehicleId/fines/new" params={{ householdId: household.id, vehicleId }} data-testid="fine-new">
              {t("vehicles.fines.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      {() => (
        <PagedList query={fines} isEmpty={items.length === 0} empty={<EmptyState text={t("vehicles.fines.empty")} testId="fines-empty" />}>
          <ul className="flex flex-col gap-2">
            {items.map((fine) => (
              <FineRow key={fine.id} householdId={household.id} fine={fine} today={today} memberName={memberName} />
            ))}
          </ul>
        </PagedList>
      )}
    </VehicleScreen>
  );
}

export function FineNewPage({ household, vehicleId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; onSaved(fineId: string): void; onCancel(): void }) {
  const t = useTranslations();
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" title={t("vehicles.fines.new")} testId="fine-new-page">
      {(vehicle) => (
        <Writable household={household} vehicle={vehicle} permission="vehicles.record.create">
          <FineForm
            household={household}
            vehicle={vehicle}
            onSaved={(saved) => {
              keepNotice(saved);
              onSaved(saved.id);
            }}
            onCancel={onCancel}
          />
        </Writable>
      )}
    </VehicleScreen>
  );
}

function FineView({ household, vehicle, fine, notice, showNotice, onEdit, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; fine: FineDetail; notice: Notice | undefined; showNotice(saved: FineDetail): void; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const currency = useCurrency(household.id);
  const memberName = useMemberName(household.id);
  const { day, money } = useFormat();
  const { settings } = useVehiclesConfig(household.id);
  const reduced = useReducedText(household.id, today)(fine);
  const update = useUpdateFine();
  const status = useUpdateFine();
  const pay = usePayFine();
  const remove = useRemoveFine();
  const [paying, setPaying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const target = { householdId: household.id, vehicleId: vehicle.id, fineId: fine.id };
  const writable = fine.canUpdate && mayWrite(household, vehicle, "vehicles.record.update");
  const payable = fine.status === "PENDING" || fine.status === "APPEALED";
  const amount = (cents: number | null) => (cents === null || !currency ? null : money(cents, currency));
  const cost = costWithNotice(fine.cost, notice);
  const change = (next: "PENDING" | "APPEALED" | "CANCELLED", done?: () => void) =>
    status.mutate(
      { ...target, status: next },
      {
        onSuccess: (saved) => {
          showNotice(saved);
          done?.();
        },
      },
    );
  if (paying && writable && payable) {
    return (
      <PaymentForm
        household={household}
        title={t("vehicles.fines.payTitle")}
        submitLabel={t("vehicles.fines.pay")}
        since={fine.offenseDate}
        propose={(paidOn) => fineAmountOn(fine, paidOn)}
        proposedHint={(paidOn) => (fine.reducedAmountCents === null ? undefined : t(fineAmountOn(fine, paidOn) < fine.fullAmountCents ? "vehicles.fines.payReduced" : "vehicles.fines.payFull"))}
        createByDefault={settings.createExpenseByDefault.fine}
        pending={pay.isPending}
        error={pay.error}
        onPay={(input) =>
          pay.mutate(
            { ...target, ...input },
            {
              onSuccess: (saved) => {
                showNotice(saved);
                setPaying(false);
              },
            },
          )
        }
        onCancel={() => {
          pay.reset();
          setPaying(false);
        }}
      />
    );
  }
  return (
    <>
      <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold break-words">
        {fine.description}
        <FineStatusBadge status={fine.status} />
      </h1>
      <SavedWarnings notice={notice} />
      {fine.status === "PENDING" && fine.reducedUntilDate ? (
        <p className="text-sm" data-testid="fine-reduced">
          {reduced ?? (fine.reducedUntilDate < today ? t("vehicles.fines.reducedExpired") : null)}
        </p>
      ) : null}
      {writable ? (
        <div className="flex flex-wrap gap-2" data-testid="fine-actions">
          {payable ? (
            <Button onClick={() => setPaying(true)} data-testid="fine-pay">
              {t("vehicles.fines.pay")}
            </Button>
          ) : null}
          {fine.status === "PENDING" ? (
            <Button variant="secondary" disabled={status.isPending} onClick={() => change("APPEALED")} data-testid="fine-appeal">
              {t("vehicles.fines.action.APPEALED")}
            </Button>
          ) : null}
          {payable ? (
            <Button variant="secondary" disabled={status.isPending} onClick={() => setCancelling(true)} data-testid="fine-cancel">
              {t("vehicles.fines.action.CANCELLED")}
            </Button>
          ) : null}
          {fine.status === "APPEALED" || fine.status === "CANCELLED" ? (
            <Button variant="secondary" disabled={status.isPending} onClick={() => change("PENDING")} data-testid="fine-pending">
              {t("vehicles.payment.reopen")}
            </Button>
          ) : null}
          {fine.status === "PAID" ? <ReopenPayment title={t("vehicles.fines.reopenTitle")} documentCount={documentsLostWith(fine.cost)} pending={status.isPending} error={status.error} onReopen={(close) => change("PENDING", close)} /> : null}
        </div>
      ) : null}
      {fine.status === "PAID" || cancelling ? null : <ErrorNote error={status.error} />}
      <ConfirmDialog
        open={cancelling}
        title={t("vehicles.fines.cancelTitle")}
        confirmLabel={t("vehicles.fines.action.CANCELLED")}
        cancelLabel={t("common.cancel")}
        pending={status.isPending}
        onConfirm={() => change("CANCELLED", () => setCancelling(false))}
        onCancel={() => {
          status.reset();
          setCancelling(false);
        }}
      >
        <p>{t("vehicles.fines.cancelBody")}</p>
        <ErrorNote error={status.error} />
      </ConfirmDialog>
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("vehicles.fines.field.offenseDate")}>{day(fine.offenseDate)}</DataRow>
          <DataRow label={t("vehicles.fines.field.fullAmount")}>{amount(fine.fullAmountCents)}</DataRow>
          <DataRow label={t("vehicles.fines.field.notifiedOn")}>{fine.notifiedOn ? day(fine.notifiedOn) : null}</DataRow>
          <DataRow label={t("vehicles.fines.field.reducedAmount")}>{amount(fine.reducedAmountCents)}</DataRow>
          <DataRow label={t("vehicles.fines.field.reducedUntilDate")}>{fine.reducedUntilDate ? day(fine.reducedUntilDate) : null}</DataRow>
          <DataRow label={t("vehicles.payment.paidOn")}>{fine.paidOn ? day(fine.paidOn) : null}</DataRow>
          <DataRow label={t("vehicles.payment.amount")}>{amount(fine.amountCents)}</DataRow>
          <DataRow label={t("vehicles.fines.field.driver")}>{fine.driverMemberId ? memberName(fine.driverMemberId) : null}</DataRow>
          <DataRow label={t("vehicles.fines.field.points")}>{fine.pointsDeducted === 0 ? null : fine.pointsDeducted}</DataRow>
          <DataRow label={t("vehicles.fines.field.authority")}>{fine.authority}</DataRow>
          <DataRow label={t("vehicles.fines.field.referenceNumber")}>{fine.referenceNumber}</DataRow>
          <DataRow label={t("vehicles.fines.field.location")}>{fine.location}</DataRow>
          <DataRow label={t("vehicles.common.notes")}>{fine.notes}</DataRow>
        </dl>
      </Card>
      {cost ? (
        <Card title={t("vehicles.records.cost")}>
          <CostBadge householdId={household.id} cost={cost} />
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("vehicles.fines.notice")}</h2>
        <LinkedFiles household={household} entity={{ refModule: "vehicles", refType: "fine", refId: fine.id }} fileRole="document" label={t("vehicles.fines.addNotice")} writable={writable} onAdd={(documentAttachmentIds) => update.mutateAsync({ ...target, documentAttachmentIds })} />
        <ErrorNote error={update.error} />
      </section>
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Button variant="secondary" onClick={onEdit} data-testid="fine-edit">
            {t("vehicles.common.edit")}
          </Button>
        ) : null}
        {fine.canDelete && mayWrite(household, vehicle, "vehicles.record.delete") ? (
          <RemoveRecord
            title={t("vehicles.fines.removeTitle", { description: fine.description })}
            description={t("vehicles.fines.removeBody")}
            cost={fine.cost}
            pending={remove.isPending}
            error={remove.error}
            onRemove={(options) => remove.mutate({ ...target, ...options }, { onSuccess: onRemoved })}
          />
        ) : null}
      </div>
    </>
  );
}

/** Ficha de una multa: pagar, recurrir, volver a pendiente, coste, notificación y edición. */
export function FinePage({ household, vehicleId, fineId, editing, onEditing, onRemoved }: { household: HouseholdView; vehicleId: string; fineId: string; editing: boolean; onEditing(editing: boolean): void; onRemoved(): void }) {
  const t = useTranslations();
  const fine = useFine(household.id, vehicleId, fineId);
  const [notice, showNotice] = useSavedNotice(fineId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" testId="fine-page" {...(editing ? { title: t("vehicles.fines.edit") } : {})}>
      {(vehicle) => (
        <Loaded query={fine} notFound={t("vehicles.fines.missing")}>
          {(data) =>
            editing ? (
              <Writable household={household} vehicle={vehicle} permission="vehicles.record.update">
                <FineForm
                  key={data.id}
                  household={household}
                  vehicle={vehicle}
                  fine={data}
                  onCancel={() => onEditing(false)}
                  onSaved={(saved) => {
                    showNotice(saved);
                    onEditing(false);
                  }}
                />
              </Writable>
            ) : (
              <FineView household={household} vehicle={vehicle} fine={data} notice={notice} showNotice={showNotice} onEdit={() => onEditing(true)} onRemoved={onRemoved} />
            )
          }
        </Loaded>
      )}
    </VehicleScreen>
  );
}
