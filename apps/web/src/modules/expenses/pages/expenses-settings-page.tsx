import { useState } from "react";
import { useTranslations } from "use-intl";
import { useMembers } from "@fogarr/core/client";
import { useExpensesSettings, useMemberProfiles, useSetExpensesSettings, useSetMemberProfile } from "@fogarr/module-expenses/client/use-settings";
import { MAX_SHARES } from "@fogarr/module-expenses/domain/splits";
import { EXPENSE_SETTLEMENT_METHODS } from "@fogarr/module-expenses/domain/types";
import type { MemberProfile } from "@fogarr/module-expenses/domain/types";
import { failureText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Card, CheckboxField, SelectField, SwitchField, TextField } from "@/ui";
import { ExpensesTabs } from "../components/expenses-tabs";
import { GuardiansCard } from "../components/guardians-card";

function ProfileRow({ householdId, profile, name, disabled }: { householdId: string; profile: MemberProfile; name: string; disabled: boolean }) {
  const t = useTranslations();
  const set = useSetMemberProfile();
  const [shares, setShares] = useState(String(profile.defaultShares));
  function saveShares(): void {
    const value = Number(shares);
    if (!/^\d+$/.test(shares) || value < 1 || value > MAX_SHARES) return setShares(String(profile.defaultShares));
    if (value !== profile.defaultShares) set.mutate({ householdId, memberId: profile.memberId, defaultShares: value });
  }
  return (
    <li className="flex flex-col gap-2 rounded-card border border-border p-3" data-member={name}>
      <SwitchField
        label={name}
        description={t("expenses.settings.include")}
        checked={profile.includeInDefaultSplit}
        disabled={disabled || set.isPending}
        onChange={(event) => set.mutate({ householdId, memberId: profile.memberId, includeInDefaultSplit: event.target.checked })}
      />
      <TextField label={t("expenses.settings.shares", { name })} inputMode="numeric" value={shares} disabled={disabled || set.isPending} onChange={(event) => setShares(event.target.value)} onBlur={saveShares} />
      {set.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(set.error, t)}
        </p>
      ) : null}
    </li>
  );
}

/**
 * Ajustes de Gastos (RF-GAS-18, RF-GAS-19 y RF-GAS-20): quién paga lo de quien no tiene cuenta, el reparto predeterminado del hogar y, por
 * miembro, si entra en él y con qué peso; solo afectan a los gastos nuevos. Y los métodos de
 * pago que el hogar ofrece al saldar (RF-GAS-37): al menos uno.
 */
export function ExpensesSettingsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const settings = useExpensesSettings(household.id);
  const profiles = useMemberProfiles(household.id);
  const members = useMembers(household.id);
  const set = useSetExpensesSettings();
  const readOnly = household.status !== "ACTIVE";
  const name = (memberId: string) => members.data?.items.find((member) => member.id === memberId)?.displayName ?? "—";

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-settings">
      <h1 className="text-xl font-bold">{t("expenses.settings.title")}</h1>
      <ExpensesTabs household={household} />
      {settings.isPending || profiles.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {settings.isError || profiles.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("expenses.settings.loadError")}
        </p>
      ) : null}
      {settings.data ? (
        <Card title={t("expenses.settings.defaultSplit")}>
          <SelectField
            label={t("expenses.settings.defaultSplit")}
            hint={t("expenses.settings.defaultSplitHint")}
            value={settings.data.defaultSplitStrategy}
            disabled={readOnly || set.isPending}
            onChange={(event) => set.mutate({ householdId: household.id, defaultSplitStrategy: event.target.value as "EQUAL" | "SHARES" })}
            options={(["EQUAL", "SHARES"] as const).map((value) => ({ value, label: t(`expenses.strategy.${value}`) }))}
          />
          {set.isError ? (
            <p role="alert" className="text-sm text-danger">
              {failureText(set.error, t)}
            </p>
          ) : null}
        </Card>
      ) : null}
      {settings.data ? (
        <Card title={t("expenses.settings.methods")}>
          <p className="text-sm text-muted">{t("expenses.settings.methodsHint")}</p>
          <div className="flex flex-col gap-2" data-testid="settlement-methods">
            {EXPENSE_SETTLEMENT_METHODS.map((method) => {
              const enabled = settings.data.settlementMethods;
              const checked = enabled.includes(method);
              return (
                <CheckboxField
                  key={method}
                  label={t(`expenses.method.${method}`)}
                  checked={checked}
                  // El último método activo no se puede quitar.
                  disabled={readOnly || set.isPending || (checked && enabled.length === 1)}
                  onChange={(event) =>
                    set.mutate({ householdId: household.id, settlementMethods: EXPENSE_SETTLEMENT_METHODS.filter((candidate) => (candidate === method ? event.target.checked : enabled.includes(candidate))) })
                  }
                />
              );
            })}
          </div>
        </Card>
      ) : null}
      {profiles.data && members.data ? (
        <Card title={t("expenses.settings.profiles")}>
          <p className="text-sm text-muted">{t("expenses.settings.profilesHint")}</p>
          <ul className="flex flex-col gap-2" data-testid="member-profiles">
            {profiles.data.items.map((profile) => (
              <ProfileRow key={`${profile.memberId}:${profile.defaultShares}`} householdId={household.id} profile={profile} name={name(profile.memberId)} disabled={readOnly} />
            ))}
          </ul>
        </Card>
      ) : null}
      {profiles.data && members.data ? <GuardiansCard householdId={household.id} members={members.data.items} profiles={profiles.data.items} disabled={readOnly} /> : null}
    </div>
  );
}
