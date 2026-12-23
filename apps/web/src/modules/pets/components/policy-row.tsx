import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useInsurancePolicies } from "@fogarr/module-pets/client/use-insurance";
import type { InsurancePolicy } from "@fogarr/module-pets/domain/types";
import { telHref } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { actionLinkClass, Badge, linkClass, PagedList, useEnumLabel, useFormat } from "./shared";

export function PolicyStatusBadge({ status }: { status: string }) {
  const label = useEnumLabel();
  return (
    <Badge tone={status === "ACTIVE" ? "primary" : status === "EXPIRED" ? "danger" : "muted"} data-testid="policy-status">
      {label("policyStatus", status)}
    </Badge>
  );
}

/** «Llamar a siniestros»: lo que hace falta con prisa. */
export function ClaimsPhone({ policy }: { policy: Pick<InsurancePolicy, "claimsPhone" | "insurerName"> }) {
  const t = useTranslations();
  if (!policy.claimsPhone) return null;
  return (
    <a href={telHref(policy.claimsPhone)} className={actionLinkClass} aria-label={t("pets.insurance.callClaimsOf", { name: policy.insurerName, phone: policy.claimsPhone })} data-testid="policy-claims">
      {t("pets.insurance.callClaims", { phone: policy.claimsPhone })}
    </a>
  );
}

/** Una póliza en su lista: a quién cubre, cuándo se renueva y a quién llamar. */
export function PolicyRow({ household, policy, showPets = false }: { household: HouseholdView; policy: InsurancePolicy; showPets?: boolean }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { day } = useFormat(household);
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="policy" data-policy={policy.id}>
      <p className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/h/$householdId/pets/insurance" params={{ householdId: household.id }} search={{ policy: policy.id }} className={`inline-flex min-h-11 min-w-0 items-center font-medium break-words ${linkClass}`}>
          {policy.insurerName}
        </Link>
        <PolicyStatusBadge status={policy.status} />
      </p>
      <p className="text-sm text-muted">{[label("insuranceType", policy.type), ...(showPets ? policy.pets.map((pet) => pet.name) : [])].join(" · ")}</p>
      {policy.renewalDate && policy.status !== "CANCELLED" ? <p className="text-sm">{t("pets.insurance.renewsOn", { date: day(policy.renewalDate) })}</p> : null}
      <ClaimsPhone policy={policy} />
    </li>
  );
}

/** Los seguros de una mascota, en sus papeles. */
export function PetInsurance({ household, petId }: { household: HouseholdView; petId: string }) {
  const t = useTranslations();
  const policies = useInsurancePolicies(household.id, petId);
  const items = (policies.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <section className="flex flex-col gap-2" data-testid="pet-insurance">
      <h2 className="text-base font-semibold">{t("pets.nav.insurance")}</h2>
      <PagedList query={policies} isEmpty={items.length === 0} empty={<p className="text-sm text-muted">{t("pets.insurance.emptyPet")}</p>}>
        <ul className="flex flex-col gap-2">
          {items.map((policy) => (
            <PolicyRow key={policy.id} household={household} policy={policy} />
          ))}
        </ul>
      </PagedList>
      <Link to="/h/$householdId/pets/insurance" params={{ householdId: household.id }} className={actionLinkClass}>
        {t("pets.insurance.seeAll")}
      </Link>
    </section>
  );
}
