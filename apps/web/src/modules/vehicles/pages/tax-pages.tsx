import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { usePayTax, useRemoveTaxPayment, useTaxPayment, useTaxPayments, useUpdateTaxPayment } from "@fogarr/module-vehicles/client/use-taxes";
import type { TaxPaymentDetail } from "@fogarr/module-vehicles/contract";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { CostBadge, useToday, documentsLostWith } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { LinkedFiles } from "../components/files";
import { PaymentForm } from "../components/payment-form";
import { ReopenPayment } from "../components/reopen-payment";
import { costWithNotice, keepNotice, SavedWarnings, useSavedNotice, type Notice } from "../components/saved-notice";
import { actionLinkClass, DataRow, EmptyState, ErrorNote, Loaded, mayWrite, PagedList, useCurrency, useFormat, useVehiclesConfig } from "../components/shared";
import { TaxForm } from "../components/tax-form";
import { TaxRow, TaxStatusBadge, useTaxName } from "../components/tax-row";
import { VehicleScreen, Writable } from "../components/vehicle-screen";

/** Impuesto de circulación de un vehículo, por años (RF-VEH-25). */
export function TaxesPage({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const taxName = useTaxName(household.id);
  const taxes = useTaxPayments(household.id, vehicleId);
  const items = (taxes.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <VehicleScreen
      household={household}
      vehicleId={vehicleId}
      tab="papers"
      title={taxName}
      testId="taxes-page"
      action={(vehicle) =>
        vehicle.hasTax && mayWrite(household, vehicle, "vehicles.record.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/vehicles/$vehicleId/taxes/new" params={{ householdId: household.id, vehicleId }} data-testid="tax-new">
              {t("vehicles.taxes.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      {(vehicle) => (
        <>
          {vehicle.hasTax && vehicle.isTaxExempt ? <p className="text-sm">{t("vehicles.taxes.exempt")}</p> : null}
          <PagedList query={taxes} isEmpty={items.length === 0} empty={<EmptyState text={t(vehicle.hasTax ? "vehicles.taxes.empty" : "vehicles.errors.SECTION_DISABLED")} testId="taxes-empty" />}>
            <ul className="flex flex-col gap-2">
              {items.map((tax) => (
                <TaxRow key={tax.id} householdId={household.id} tax={tax} today={today} />
              ))}
            </ul>
          </PagedList>
        </>
      )}
    </VehicleScreen>
  );
}

export function TaxNewPage({ household, vehicleId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; onSaved(taxPaymentId: string): void; onCancel(): void }) {
  const t = useTranslations();
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" title={t("vehicles.taxes.newTitle")} testId="tax-new-page">
      {(vehicle) =>
        vehicle.hasTax ? (
          <Writable household={household} vehicle={vehicle} permission="vehicles.record.create">
            <TaxForm
              household={household}
              vehicle={vehicle}
              onSaved={(saved) => {
                keepNotice(saved);
                onSaved(saved.id);
              }}
              onCancel={onCancel}
            />
          </Writable>
        ) : (
          <EmptyState text={t("vehicles.errors.SECTION_DISABLED")} testId="section-disabled" />
        )
      }
    </VehicleScreen>
  );
}

/** El pendiente del año siguiente, que nace al pagar éste (RF-VEH-25 b). */
function NextTax({ householdId, tax }: { householdId: string; tax: TaxPaymentDetail }) {
  const t = useTranslations();
  const taxes = useTaxPayments(householdId, tax.vehicleId);
  const next = (taxes.data?.pages ?? []).flatMap((page) => page.items).find((item) => item.year === tax.year + 1 && item.paidOn === null);
  if (!next) return null;
  const year = String(next.year);
  return (
    <output className="block rounded-card border border-border p-3 text-sm" data-testid="tax-next">
      <span className="block">{t("vehicles.taxes.nextCreated", { year })}</span>
      <Link to="/h/$householdId/vehicles/$vehicleId/taxes/$taxPaymentId" params={{ householdId, vehicleId: tax.vehicleId, taxPaymentId: next.id }} className={actionLinkClass}>
        {t("vehicles.taxes.nextOpen", { year })}
      </Link>
    </output>
  );
}

function TaxView({ household, vehicle, tax, notice, showNotice, onEdit, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; tax: TaxPaymentDetail; notice: Notice | undefined; showNotice(saved: TaxPaymentDetail): void; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const taxName = useTaxName(household.id);
  const currency = useCurrency(household.id);
  const { day, money } = useFormat();
  const { settings } = useVehiclesConfig(household.id);
  const update = useUpdateTaxPayment();
  const reopen = useUpdateTaxPayment();
  const pay = usePayTax();
  const remove = useRemoveTaxPayment();
  const [paying, setPaying] = useState(false);
  const target = { householdId: household.id, vehicleId: vehicle.id, taxPaymentId: tax.id };
  const year = String(tax.year);
  const writable = tax.canUpdate && mayWrite(household, vehicle, "vehicles.record.update");
  const cost = costWithNotice(tax.cost, notice);
  if (paying && writable && tax.paidOn === null) {
    return (
      <PaymentForm
        household={household}
        title={t("vehicles.taxes.payTitle", { year })}
        submitLabel={t("vehicles.taxes.pay")}
        propose={() => tax.amountCents}
        proposedHint={() => (tax.isAmountEstimated ? t("vehicles.taxes.estimatedHint") : undefined)}
        createByDefault={settings.createExpenseByDefault.taxPayment}
        receiptLabel={t("vehicles.taxes.addReceipt")}
        pending={pay.isPending}
        error={pay.error}
        onPay={(input, receiptIds) =>
          pay.mutate(
            // La lista de ficheros es la completa: con los que ya tenía.
            { ...target, ...input, ...(receiptIds.length > 0 ? { receiptAttachmentIds: [...tax.receiptAttachmentIds, ...receiptIds] } : {}) },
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
        {taxName} · {tax.year}
        <TaxStatusBadge tax={tax} today={today} />
      </h1>
      <SavedWarnings notice={notice} />
      {tax.paidOn === null ? null : <NextTax householdId={household.id} tax={tax} />}
      {writable && tax.paidOn === null ? (
        <Button className="self-start" onClick={() => setPaying(true)} data-testid="tax-pay">
          {t("vehicles.taxes.pay")}
        </Button>
      ) : null}
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t(tax.paidOn === null ? "vehicles.taxes.field.expected" : "vehicles.payment.amount")}>
            {tax.amountCents === null || !currency ? null : tax.isAmountEstimated ? t("vehicles.taxes.estimated", { amount: money(tax.amountCents, currency) }) : money(tax.amountCents, currency)}
          </DataRow>
          <DataRow label={t("vehicles.taxes.field.dueDate")}>{tax.dueDate ? day(tax.dueDate) : t("vehicles.taxes.noDueDate")}</DataRow>
          <DataRow label={t("vehicles.payment.paidOn")}>{tax.paidOn ? day(tax.paidOn) : null}</DataRow>
          <DataRow label={t("vehicles.taxes.field.municipality")}>{tax.municipality}</DataRow>
          <DataRow label={t("vehicles.common.notes")}>{tax.notes}</DataRow>
        </dl>
      </Card>
      {cost ? (
        <Card title={t("vehicles.records.cost")}>
          <CostBadge householdId={household.id} cost={cost} />
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("vehicles.taxes.receipts")}</h2>
        <LinkedFiles household={household} entity={{ refModule: "vehicles", refType: "taxPayment", refId: tax.id }} fileRole="receipt" label={t("vehicles.taxes.addReceipt")} writable={writable} onAdd={(receiptAttachmentIds) => update.mutateAsync({ ...target, receiptAttachmentIds })} />
        <ErrorNote error={update.error} />
      </section>
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Button variant="secondary" onClick={onEdit} data-testid="tax-edit">
            {t("vehicles.common.edit")}
          </Button>
        ) : null}
        {writable && tax.paidOn !== null ? (
          <ReopenPayment
            title={t("vehicles.taxes.reopenTitle", { year })}
            pending={reopen.isPending}
            error={reopen.error}
            documentCount={documentsLostWith(tax.cost)}
            onReopen={(close) =>
              reopen.mutate(
                { ...target, paidOn: null },
                {
                  onSuccess: (saved) => {
                    showNotice(saved);
                    close();
                  },
                },
              )
            }
          />
        ) : null}
        {tax.canDelete && mayWrite(household, vehicle, "vehicles.record.delete") ? (
          <RemoveRecord
            title={t("vehicles.taxes.removeTitle", { year })}
            description={t("vehicles.taxes.removeBody")}
            cost={tax.cost}
            pending={remove.isPending}
            error={remove.error}
            onRemove={(options) => remove.mutate({ ...target, ...options }, { onSuccess: onRemoved })}
          />
        ) : null}
      </div>
    </>
  );
}

/** Ficha del impuesto de un año: pagar, volver a pendiente, coste, justificantes y edición. */
export function TaxPage({ household, vehicleId, taxPaymentId, editing, onEditing, onRemoved }: { household: HouseholdView; vehicleId: string; taxPaymentId: string; editing: boolean; onEditing(editing: boolean): void; onRemoved(): void }) {
  const t = useTranslations();
  const tax = useTaxPayment(household.id, vehicleId, taxPaymentId);
  const [notice, showNotice] = useSavedNotice(taxPaymentId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" testId="tax-page" {...(editing ? { title: t("vehicles.taxes.edit") } : {})}>
      {(vehicle) => (
        <Loaded query={tax} notFound={t("vehicles.taxes.missing")}>
          {(data) =>
            editing ? (
              <Writable household={household} vehicle={vehicle} permission="vehicles.record.update">
                <TaxForm
                  key={data.id}
                  household={household}
                  vehicle={vehicle}
                  tax={data}
                  onCancel={() => onEditing(false)}
                  onSaved={(saved) => {
                    showNotice(saved);
                    onEditing(false);
                  }}
                />
              </Writable>
            ) : (
              <TaxView household={household} vehicle={vehicle} tax={data} notice={notice} showNotice={showNotice} onEdit={() => onEditing(true)} onRemoved={onRemoved} />
            )
          }
        </Loaded>
      )}
    </VehicleScreen>
  );
}
