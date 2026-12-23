import { useState } from "react";
import { useTranslations } from "use-intl";
import type { Member } from "@fogarr/core/contract";
import { useSetMemberGuardians } from "@fogarr/module-expenses/client/use-settings";
import { canBeGuardian, canHaveGuardians, MAX_GUARDIANS } from "@fogarr/module-expenses/domain/guardians";
import type { MemberProfile } from "@fogarr/module-expenses/domain/types";
import { failureText } from "@/core/api";
import { Button, Card, CheckboxField } from "@/ui";

const facts = (member: Member) => ({ id: member.id, hasAccount: member.hasAccount, active: member.status === "ACTIVE" });

function GuardiansRow({ householdId, dependent, adults, saved, disabled }: { householdId: string; dependent: Member; adults: readonly Member[]; saved: readonly string[]; disabled: boolean }) {
  const t = useTranslations();
  const set = useSetMemberGuardians();
  // Se guarda con un botón, no casilla a casilla: a medias, uno solo cargaría un momento con todo.
  const [draft, setDraft] = useState<readonly string[] | null>(null);
  const chosen = adults.filter((adult) => (draft ?? saved).includes(adult.id)).map((adult) => adult.id);
  const changed = draft !== null && (chosen.length !== saved.length || chosen.some((id) => !saved.includes(id)));
  const full = chosen.length >= MAX_GUARDIANS;
  return (
    <li className="flex flex-col gap-2 rounded-card border border-border p-3" data-member={dependent.displayName}>
      <fieldset className="flex flex-col gap-2" disabled={disabled || set.isPending}>
        <legend className="mb-2 text-sm font-medium">{t("expenses.guardians.of", { name: dependent.displayName })}</legend>
        {adults.map((adult) => {
          const checked = chosen.includes(adult.id);
          return (
            <CheckboxField
              key={adult.id}
              label={adult.isSelf ? `${adult.displayName} (${t("core.member.you")})` : adult.displayName}
              checked={checked}
              disabled={full && !checked}
              onChange={(event) => {
                set.reset();
                setDraft(event.target.checked ? [...chosen, adult.id] : chosen.filter((id) => id !== adult.id));
              }}
            />
          );
        })}
      </fieldset>
      {full && adults.length > MAX_GUARDIANS ? <p className="text-sm text-muted">{t("expenses.guardians.max", { max: MAX_GUARDIANS })}</p> : null}
      {chosen.length === 0 ? (
        <p className="text-sm text-muted" data-testid="guardians-none">
          {t("expenses.guardians.none")}
        </p>
      ) : null}
      <Button
        variant="secondary"
        className="self-start"
        disabled={disabled || !changed || set.isPending}
        onClick={() => set.mutate({ householdId, memberId: dependent.id, guardianMemberIds: chosen }, { onSuccess: () => setDraft(null) })}
      >
        {t("expenses.guardians.save", { name: dependent.displayName })}
      </Button>
      <output className="text-sm text-muted">{set.isSuccess && !changed ? t("expenses.guardians.saved") : null}</output>
      {set.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(set.error, t)}
        </p>
      ) : null}
    </li>
  );
}

/**
 * Tutores de cada miembro sin cuenta (RF-GAS-19): quién paga su parte. Sin nadie que pueda tenerlos no se
 * pinta. Los permisos y las reglas los decide el servidor.
 */
export function GuardiansCard({ householdId, members, profiles, disabled }: { householdId: string; members: readonly Member[]; profiles: readonly MemberProfile[]; disabled: boolean }) {
  const t = useTranslations();
  const dependents = members.filter((member) => canHaveGuardians(facts(member)));
  const adults = members.filter((member) => canBeGuardian(facts(member)));
  if (dependents.length === 0 || adults.length === 0) return null;
  return (
    <Card title={t("expenses.guardians.title")}>
      <p className="text-sm text-muted">{t("expenses.guardians.hint")}</p>
      <p className="text-sm text-muted">{t("expenses.guardians.effects")}</p>
      <ul className="flex flex-col gap-2" data-testid="member-guardians">
        {dependents.map((dependent) => (
          <GuardiansRow
            key={dependent.id}
            householdId={householdId}
            dependent={dependent}
            adults={adults}
            saved={profiles.find((profile) => profile.memberId === dependent.id)?.guardianMemberIds ?? []}
            disabled={disabled}
          />
        ))}
      </ul>
    </Card>
  );
}
