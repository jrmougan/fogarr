import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { useInsurancePolicies, useInsurancePolicy, useRemoveInsurancePolicy, useRenewInsurancePolicy, useUpdateInsurancePolicy } from "@fogarr/module-pets/client/use-insurance";
import { usePets } from "@fogarr/module-pets/client/use-pets";
import { nextRenewal } from "@fogarr/module-pets/client/use-policy-form";
import type { InsurancePolicy } from "@fogarr/module-pets/domain/types";
import { useToday } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon } from "@/ui";
import { RemoveRecord } from "../components/cost";
import { DateField } from "../components/fields";
import { LinkedFiles } from "../components/files";
import { PetsPage, ReadOnlyNote } from "../components/page";
import { PolicyForm } from "../components/policy-form";
import { ClaimsPhone, PolicyRow, PolicyStatusBadge } from "../components/policy-row";
import { ServicesSection } from "../components/services-section";
import { backClass, ContactLine, DataRow, EmptyState, ErrorNote, linkClass, Loaded, mayDo, PagedList, useCurrency, useEnumLabel, useFormat } from "../components/shared";
import type { InsuranceSearch } from "./search";

/** «Renovada» (RF-MAS-71): se envía la fecha que se ve, para que dos personas a la vez no la muevan dos años. */
function RenewPolicy({ household, policy }: { household: HouseholdView; policy: InsurancePolicy }) {
  const t = useTranslations();
  const renew = useRenewInsurancePolicy();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  // Se fija al abrir: si otra persona la renueva entretanto, no pasa sola a dos años.
  const date = typed ?? "";
  const close = () => {
    setOpen(false);
    setTyped(null);
    renew.reset();
  };
  return (
    <>
      <Button
        onClick={() => {
          setTyped(nextRenewal(policy));
          setOpen(true);
        }}
        data-testid="policy-renew"
      >
        {t("pets.insurance.renewed")}
      </Button>
      <ConfirmDialog
        open={open}
        title={t("pets.insurance.renewTitle")}
        confirmLabel={t("pets.insurance.renewed")}
        cancelLabel={t("common.cancel")}
        pending={renew.isPending}
        confirmDisabled={!isPlainDate(date) || (policy.renewalDate !== null && date <= policy.renewalDate)}
        onCancel={close}
        onConfirm={() => (isPlainDate(date) ? renew.mutate({ householdId: household.id, policyId: policy.id, renewalDate: date }, { onSuccess: close }) : undefined)}
      >
        <p>{t("pets.insurance.renewHint")}</p>
        <DateField label={t("pets.insurance.nextRenewal")} value={date} onChange={setTyped} required {...(policy.renewalDate ? { min: policy.renewalDate } : {})} />
        <ErrorNote error={renew.error} />
      </ConfirmDialog>
    </>
  );
}

interface PolicyProps {
  household: HouseholdView;
  record?: string | undefined;
  onRecord(recordId: string | undefined): void;
  onRemoved(): void;
}

function PolicyDetail({ household, policy, record, onRecord, onRemoved }: PolicyProps & { policy: InsurancePolicy }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const today = useToday(household.timezone);
  const currency = useCurrency(household.id);
  const { day, money } = useFormat(household);
  const [editing, setEditing] = useState(false);
  const pets = usePets(household.id, { enabled: editing });
  const update = useUpdateInsurancePolicy();
  const remove = useRemoveInsurancePolicy();
  const amount = (cents: number | null) => (cents !== null && currency ? money(cents, currency) : null);
  if (editing) return <Loaded query={pets}>{({ items }) => <PolicyForm household={household} pets={items} policy={policy} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />}</Loaded>;
  const cancelled = policy.status === "CANCELLED";
  const due = !cancelled && policy.renewalDate !== null && policy.renewalDate <= today;
  return (
    <>
      <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold break-words">
        {policy.insurerName}
        <PolicyStatusBadge status={policy.status} />
      </h1>
      <ClaimsPhone policy={policy} />
      {due ? (
        <p className="text-sm font-medium" data-testid="policy-due">
          {t("pets.insurance.due")}
        </p>
      ) : null}
      {policy.canUpdate ? (
        <div className="flex flex-wrap gap-2">
          {cancelled ? null : <RenewPolicy household={household} policy={policy} />}
          <Button variant="secondary" onClick={() => setEditing(true)} data-testid="record-edit">
            {t("pets.common.edit")}
          </Button>
        </div>
      ) : null}
      <Card>
        <dl className="flex flex-col gap-2">
          <DataRow label={t("pets.insurance.field.pets")}>
            <span className="flex flex-wrap gap-x-3">
              {policy.pets.map((pet) => (
                <Link key={pet.id} to="/h/$householdId/pets/$petId" params={{ householdId: household.id, petId: pet.id }} className={`inline-flex min-h-11 items-center ${linkClass}`}>
                  {pet.name}
                </Link>
              ))}
            </span>
          </DataRow>
          <DataRow label={t("pets.insurance.field.type")}>{label("insuranceType", policy.type)}</DataRow>
          <DataRow label={t("pets.insurance.field.policyNumber")}>{policy.policyNumber}</DataRow>
          <DataRow label={t("pets.insurance.field.insurerContact")}>{policy.insurerContact ? <ContactLine household={household} contact={policy.insurerContact} /> : null}</DataRow>
          <DataRow label={t("pets.insurance.field.startDate")}>{policy.startDate ? day(policy.startDate) : null}</DataRow>
          <DataRow label={t("pets.insurance.field.renewalDate")}>{policy.renewalDate ? day(policy.renewalDate) : null}</DataRow>
          <DataRow label={t("pets.insurance.field.autoRenews")}>{t(`pets.insurance.${policy.autoRenews ? "yes" : "no"}`)}</DataRow>
          <DataRow label={t("pets.insurance.field.premium")}>{amount(policy.premiumCents)}</DataRow>
          <DataRow label={t("pets.insurance.field.paymentFrequency")}>{policy.paymentFrequency ? label("paymentFrequency", policy.paymentFrequency) : null}</DataRow>
          <DataRow label={t("pets.insurance.field.coverageLimit")}>{amount(policy.coverageLimitCents)}</DataRow>
          <DataRow label={t("pets.insurance.field.deductible")}>{amount(policy.deductibleCents)}</DataRow>
          <DataRow label={t("pets.common.notes")}>{policy.notes}</DataRow>
        </dl>
      </Card>
      {can(household, "pets.cost.read") ? <ServicesSection household={household} owner={{ policy }} canAdd={mayDo(household, "pets.supply.manage")} record={record} onRecord={onRecord} /> : null}
      <Card title={t("pets.insurance.documents")}>
        <p className="text-sm text-muted">{t("pets.insurance.documentsHint")}</p>
        <LinkedFiles household={household} entity={{ refModule: "pets", refType: "insurancePolicy", refId: policy.id }} fileRole="document" label={t("pets.insurance.addDocument")} writable={policy.canUpdate} onAdd={(documentAttachmentIds) => update.mutateAsync({ householdId: household.id, policyId: policy.id, documentAttachmentIds })} />
      </Card>
      {policy.canDelete ? <RemoveRecord title={t("pets.insurance.removeTitle")} description={t("pets.insurance.removeHint")} documentCount={policy.documentCount} pending={remove.isPending} error={remove.error} onRemove={() => remove.mutate({ householdId: household.id, policyId: policy.id }, { onSuccess: onRemoved })} /> : null}
    </>
  );
}

function PolicyList({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const policies = useInsurancePolicies(household.id);
  const items = (policies.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <PagedList query={policies} isEmpty={items.length === 0} empty={<EmptyState text={t("pets.insurance.empty")} testId="insurance-empty" />}>
      <ul className="flex flex-col gap-3">
        {items.map((policy) => (
          <PolicyRow key={policy.id} household={household} policy={policy} showPets />
        ))}
      </ul>
    </PagedList>
  );
}

function OpenPolicy({ policyId, ...props }: PolicyProps & { policyId: string }) {
  const t = useTranslations();
  const policy = useInsurancePolicy(props.household.id, policyId);
  return (
    <Loaded query={policy} notFound={t("pets.insurance.missing")}>
      {(data) => <PolicyDetail {...props} policy={data} />}
    </Loaded>
  );
}

/** Seguros (RF-MAS-70 a 72): la lista o, con `?policy=`, una póliza. */
export function InsurancePage({ household, search, onRecord, onRemoved }: { household: HouseholdView; search: InsuranceSearch; onRecord(recordId: string | undefined): void; onRemoved(): void }) {
  const t = useTranslations();
  const params = { householdId: household.id };
  if (search.policy) {
    return (
      <PetsPage household={household} testId="policy-page">
        <Link to="/h/$householdId/pets/insurance" params={params} search={{}} className={backClass}>
          ← {t("pets.nav.insurance")}
        </Link>
        <OpenPolicy key={search.policy} household={household} policyId={search.policy} record={search.record} onRecord={onRecord} onRemoved={onRemoved} />
      </PetsPage>
    );
  }
  return (
    <PetsPage
      household={household}
      title={t("pets.nav.insurance")}
      back="home"
      testId="insurance-page"
      action={
        mayDo(household, "pets.insurance.manage") ? (
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/insurance/new" params={params} data-testid="policy-new">
              <Icon name="Plus" />
              {t("pets.insurance.new")}
            </Link>
          </Button>
        ) : null
      }
    >
      <PolicyList household={household} />
    </PetsPage>
  );
}

export function PolicyNewPage({ household, onSaved, onCancel }: { household: HouseholdView; onSaved(policyId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const pets = usePets(household.id);
  return (
    <PetsPage household={household} title={t("pets.insurance.new")} back="home" testId="policy-new-page">
      {mayDo(household, "pets.insurance.manage") ? (
        <Loaded query={pets}>{({ items }) => (items.length === 0 ? <EmptyState text={t("pets.visits.noPets")} /> : <PolicyForm household={household} pets={items} onSaved={(saved) => onSaved(saved.id)} onCancel={onCancel} />)}</Loaded>
      ) : (
        <ReadOnlyNote />
      )}
    </PetsPage>
  );
}
