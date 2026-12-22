import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useInsurancePolicies, useInsurancePolicy, useRemoveInsurancePolicy, useUpdateInsurancePolicy } from "@fogarr/module-vehicles/client/use-insurance";
import type { PolicyDetail } from "@fogarr/module-vehicles/contract";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import { CostBadge } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { LinkedFiles } from "../components/files";
import { PolicyForm, useDeltaText } from "../components/policy-form";
import { PolicyRow, PolicyStateBadge } from "../components/policy-row";
import { costWithNotice, keepNotice, SavedWarnings, useSavedNotice, type Notice } from "../components/saved-notice";
import { actionLinkClass, ContactLine, DataRow, EmptyState, ErrorNote, Loaded, mayWrite, PagedList, useCurrency, useEnumLabel, useFormat, useMemberName } from "../components/shared";
import { VehicleScreen, Writable } from "../components/vehicle-screen";

/** Pólizas de un vehículo, la que termina más tarde primero (RF-VEH-23). */
export function InsurancePage({ household, vehicleId }: { household: HouseholdView; vehicleId: string }) {
  const t = useTranslations();
  const policies = useInsurancePolicies(household.id, vehicleId);
  const items = (policies.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <VehicleScreen
      household={household}
      vehicleId={vehicleId}
      tab="papers"
      title={t("vehicles.insurance.title")}
      testId="insurance-page"
      action={(vehicle) =>
        vehicle.hasInsurance && mayWrite(household, vehicle, "vehicles.record.create") ? (
          <Button asChild>
            <Link to="/h/$householdId/vehicles/$vehicleId/insurance/new" params={{ householdId: household.id, vehicleId }} data-testid="policy-new">
              {t("vehicles.insurance.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      {(vehicle) => (
        <PagedList query={policies} isEmpty={items.length === 0} empty={<EmptyState text={t(vehicle.hasInsurance ? "vehicles.insurance.empty" : "vehicles.errors.SECTION_DISABLED")} testId="insurance-empty" />}>
          <ul className="flex flex-col gap-2">
            {items.map((policy) => (
              <PolicyRow key={policy.id} household={household} policy={policy} />
            ))}
          </ul>
        </PagedList>
      )}
    </VehicleScreen>
  );
}

export function PolicyNewPage({ household, vehicleId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; onSaved(policyId: string): void; onCancel(): void }) {
  const t = useTranslations();
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" title={t("vehicles.insurance.new")} testId="policy-new-page">
      {(vehicle) =>
        vehicle.hasInsurance ? (
          <Writable household={household} vehicle={vehicle} permission="vehicles.record.create">
            <PolicyForm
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

/** «Renovar»: la póliza del periodo siguiente, con los datos de esta y la prima por escribir (RF-VEH-24). */
export function PolicyRenewPage({ household, vehicleId, policyId, onSaved, onCancel }: { household: HouseholdView; vehicleId: string; policyId: string; onSaved(policyId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const policy = useInsurancePolicy(household.id, vehicleId, policyId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" title={t("vehicles.insurance.renewTitle")} testId="policy-renew-page">
      {(vehicle) => (
        <Loaded query={policy} notFound={t("vehicles.insurance.missing")}>
          {(data) => (
            <Writable household={household} vehicle={vehicle} permission="vehicles.record.create">
              <p className="text-sm text-muted">{t("vehicles.insurance.renewHint")}</p>
              <PolicyForm
                key={data.id}
                household={household}
                vehicle={vehicle}
                renews={data}
                onSaved={(saved) => {
                  keepNotice(saved);
                  onSaved(saved.id);
                }}
                onCancel={onCancel}
              />
            </Writable>
          )}
        </Loaded>
      )}
    </VehicleScreen>
  );
}

function PolicyView({ household, vehicle, policy, notice, onEdit, onRemoved }: { household: HouseholdView; vehicle: VehicleDetail; policy: PolicyDetail; notice: Notice | undefined; onEdit(): void; onRemoved(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const currency = useCurrency(household.id);
  const deltaText = useDeltaText(household.id);
  const memberName = useMemberName(household.id);
  const { date, day, money } = useFormat();
  const update = useUpdateInsurancePolicy();
  const remove = useRemoveInsurancePolicy();
  const policies = useInsurancePolicies(household.id, vehicle.id);
  const renewal = policies.data?.pages.flatMap((page) => page.items).find((item) => item.previousPolicyId === policy.id);
  const params = { householdId: household.id, vehicleId: vehicle.id };
  const target = { ...params, policyId: policy.id };
  const writable = policy.canUpdate && mayWrite(household, vehicle, "vehicles.record.update");
  const cost = costWithNotice(policy.cost, notice);
  // Sin contacto propio, la asistencia es el teléfono de emergencias de la aseguradora (RF-VEH-23 a).
  const assistance = policy.assistanceContact ?? (policy.insurerContact?.emergencyPhone ? policy.insurerContact : null);
  return (
    <>
      <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold break-words">
        {policy.insurerContact?.name ?? t("vehicles.insurance.noInsurer")}
        <PolicyStateBadge household={household} policy={policy} />
      </h1>
      <SavedWarnings notice={notice} />
      {renewal ? (
        <Link to="/h/$householdId/vehicles/$vehicleId/insurance/$policyId" params={{ ...params, policyId: renewal.id }} className={actionLinkClass} data-testid="policy-renewed">
          {t("vehicles.insurance.renewed")}
        </Link>
      ) : policies.isSuccess && vehicle.hasInsurance && mayWrite(household, vehicle, "vehicles.record.create") ? (
        <Button asChild className="self-start">
          <Link to="/h/$householdId/vehicles/$vehicleId/insurance/$policyId/renew" params={target} data-testid="policy-renew">
            {t("vehicles.insurance.renew")}
          </Link>
        </Button>
      ) : null}
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("vehicles.insurance.field.claims")}>{policy.insurerContact ? <ContactLine household={household} contact={policy.insurerContact} /> : null}</DataRow>
          <DataRow label={t("vehicles.insurance.field.assistance")}>{assistance ? <ContactLine household={household} contact={assistance} emergency /> : null}</DataRow>
          <DataRow label={t("vehicles.insurance.field.policyNumber")}>{policy.policyNumber}</DataRow>
          <DataRow label={t("vehicles.insurance.field.coverage")}>{label("coverage", policy.coverage)}</DataRow>
          <DataRow label={t("vehicles.insurance.field.excess")}>{policy.excessCents !== null && currency ? money(policy.excessCents, currency) : null}</DataRow>
          <DataRow label={t("vehicles.insurance.field.startDate")}>{day(policy.startDate)}</DataRow>
          <DataRow label={t("vehicles.insurance.field.endDate")}>{day(policy.endDate)}</DataRow>
          <DataRow label={t("vehicles.insurance.field.premium")}>
            {policy.amountCents !== null && currency ? [money(policy.amountCents, currency), policy.amountDeltaCents === null ? null : deltaText(policy.amountDeltaCents)].filter(Boolean).join(" · ") : null}
          </DataRow>
          <DataRow label={t("vehicles.insurance.field.paidOn")}>{policy.paidOn ? day(policy.paidOn) : null}</DataRow>
          <DataRow label={t("vehicles.insurance.field.paymentFrequency")}>{label("paymentFrequency", policy.paymentFrequency)}</DataRow>
          <DataRow label={t("vehicles.insurance.field.autoRenews")}>{t(policy.autoRenews ? "vehicles.insurance.yes" : "vehicles.insurance.no")}</DataRow>
          <DataRow label={t("vehicles.insurance.field.policyholder")}>{policy.policyholderMemberId ? memberName(policy.policyholderMemberId) : null}</DataRow>
          <DataRow label={t("vehicles.insurance.field.notes")}>{policy.notes}</DataRow>
        </dl>
      </Card>
      {cost ? (
        <Card title={t("vehicles.records.cost")}>
          <CostBadge householdId={household.id} cost={cost} />
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("vehicles.insurance.documents")}</h2>
        <LinkedFiles
          household={household}
          entity={{ refModule: "vehicles", refType: "insurancePolicy", refId: policy.id }}
          fileRole="document"
          label={t("vehicles.insurance.addDocument")}
          writable={writable}
          onAdd={(documentAttachmentIds) => update.mutateAsync({ ...target, documentAttachmentIds })}
        />
        <ErrorNote error={update.error} />
      </section>
      <div className="flex flex-wrap gap-2">
        {writable ? (
          <Button variant="secondary" onClick={onEdit} data-testid="policy-edit">
            {t("vehicles.common.edit")}
          </Button>
        ) : null}
        {policy.canDelete && mayWrite(household, vehicle, "vehicles.record.delete") ? (
          <RemoveRecord
            title={t("vehicles.insurance.removeTitle")}
            description={`${t("vehicles.insurance.period", { from: date(policy.startDate), to: date(policy.endDate) })}. ${t("vehicles.insurance.removeBody")}`}
            linked={policy.cost?.status === "LINKED"}
            pending={remove.isPending}
            error={remove.error}
            onRemove={(options) => remove.mutate({ ...target, ...options }, { onSuccess: onRemoved })}
          />
        ) : null}
      </div>
    </>
  );
}

/** Ficha de una póliza: teléfonos, datos, coste, documentos, «Renovar» y edición. */
export function PolicyPage({ household, vehicleId, policyId, editing, onEditing, onRemoved }: { household: HouseholdView; vehicleId: string; policyId: string; editing: boolean; onEditing(editing: boolean): void; onRemoved(): void }) {
  const t = useTranslations();
  const policy = useInsurancePolicy(household.id, vehicleId, policyId);
  const [notice, showNotice] = useSavedNotice(policyId);
  return (
    <VehicleScreen household={household} vehicleId={vehicleId} tab="papers" testId="policy-page" {...(editing ? { title: t("vehicles.insurance.edit") } : {})}>
      {(vehicle) => (
        <Loaded query={policy} notFound={t("vehicles.insurance.missing")}>
          {(data) =>
            editing ? (
              <Writable household={household} vehicle={vehicle} permission="vehicles.record.update">
                <PolicyForm
                  key={data.id}
                  household={household}
                  vehicle={vehicle}
                  policy={data}
                  onCancel={() => onEditing(false)}
                  onSaved={(saved) => {
                    showNotice(saved);
                    onEditing(false);
                  }}
                />
              </Writable>
            ) : (
              <PolicyView household={household} vehicle={vehicle} policy={data} notice={notice} onEdit={() => onEditing(true)} onRemoved={onRemoved} />
            )
          }
        </Loaded>
      )}
    </VehicleScreen>
  );
}
