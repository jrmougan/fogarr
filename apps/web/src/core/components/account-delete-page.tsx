import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useRemoveAccount } from "@fogarr/core/client";
import type { AccountRemovalCheck } from "@fogarr/core/contract";
import type { RemovedAccountName } from "@fogarr/core/kernel";
import { api } from "@/core/api";
import { leaveWithFreshPage } from "@/core/auth";
import { Button, Card, CheckboxField, RadioGroupField } from "@/ui";
import { QueryNote } from "./admin-parts";
import { IdentityProofField, useIdentityProof } from "./identity-proof";
import { useOneShot, useSecurityErrorText } from "./use-one-shot";

const linkClass = "flex min-h-11 items-center self-start text-sm text-primary underline";

/** Qué se borra y qué queda, con los nombres de los hogares. */
function Consequences({ check }: { check: AccountRemovalCheck }) {
  const t = useTranslations();
  const format = useFormatter();
  const shared = check.sharedHouseholds.map((household) => `«${household.name}»`);
  return (
    <Card title={t("core.account.removal.title")}>
      <p className="text-sm font-medium text-danger">{t("core.account.removal.irreversible")}</p>
      <h3 className="text-sm font-semibold">{t("core.account.removal.deletedTitle")}</h3>
      <ul className="list-disc pl-5 text-sm text-muted" data-testid="account-delete-deleted">
        {check.personalHouseholdId ? <li>{t("core.account.removal.deletedPersonal")}</li> : null}
        <li>{t("core.account.removal.deletedAccess")}</li>
        <li>{t("core.account.removal.deletedDevices")}</li>
      </ul>
      <h3 className="text-sm font-semibold">{t("core.account.removal.keptTitle")}</h3>
      <ul className="list-disc pl-5 text-sm wrap-anywhere text-muted" data-testid="account-delete-kept">
        <li>{shared.length > 0 ? t("core.account.removal.keptShared", { households: format.list(shared) }) : t("core.account.removal.keptNoShared")}</li>
        {shared.length > 0 ? <li>{t("core.account.removal.keptLists")}</li> : null}
        {(check.pendingRemovals ?? []).map((household) => (
          <li key={household.id} data-testid="account-delete-pending">
            {t(household.recoverable ? "core.account.removal.pendingShared" : "core.account.removal.pendingMine", { name: household.name })}
          </li>
        ))}
        <li>{t("core.account.removal.keptBackups")}</li>
      </ul>
      {check.personalHouseholdId ? (
        <>
          <h3 className="text-sm font-semibold">{t("core.account.removal.exportTitle")}</h3>
          <p className="text-sm text-muted">{t("core.account.removal.exportBody")}</p>
          <Link to="/h/$householdId/settings/export" params={{ householdId: check.personalHouseholdId }} className={linkClass} data-testid="account-delete-export">
            {t("core.account.removal.exportLink")}
          </Link>
        </>
      ) : null}
    </Card>
  );
}

/** Lo que hay que resolver antes: hogares sin otra persona propietaria y la administración de la instalación. */
function Blockers({ check }: { check: AccountRemovalCheck }) {
  const t = useTranslations();
  return (
    <Card title={t("core.account.removal.blockedTitle")}>
      <div className="flex flex-col gap-3" data-testid="account-delete-blocked">
        {check.blockers.length > 0 ? (
          <>
            <p className="text-sm">{t("core.account.removal.blockedOwner")}</p>
            <ul className="flex flex-col gap-2">
              {check.blockers.map((household) => (
                <li key={household.id} className="flex flex-col rounded-card border border-border p-3" data-blocker={household.id}>
                  <span className="font-medium wrap-anywhere">{household.name}</span>
                  <span className="text-sm text-muted">{t(household.canTransfer ? "core.account.removal.blockerTransfer" : "core.account.removal.blockerDelete")}</span>
                  <Link to="/h/$householdId/settings/danger" params={{ householdId: household.id }} className={linkClass}>
                    {t("core.account.removal.blockerOpen", { name: household.name })}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {check.lastAdmin ? (
          <div data-testid="account-delete-last-admin">
            <p className="text-sm">{t("core.account.removal.blockedAdmin")}</p>
            <Link to="/admin/users" className={linkClass}>
              {t("core.account.removal.blockedAdminLink")}
            </Link>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/**
 * Borrar mi cuenta (RF-NUC-17, `/account/delete`): qué se borra y qué queda, lo que lo impide y la
 * confirmación. Al terminar se sale a `/login` con una página nueva: no queda nada leído en la web.
 */
export function AccountDeletePage() {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const errorTextOf = useSecurityErrorText();
  const proof = useIdentityProof();
  const remove = useRemoveAccount();
  const { pending, run } = useOneShot();
  const [memberName, setMemberName] = useState<RemovedAccountName>("keep");
  const [understood, setUnderstood] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const check = proof.check.data;
  const blocked = check !== undefined && (check.blockers.length > 0 || check.lastAdmin);
  const busy = pending || done;

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || !understood || !proof.ready) return;
    setFailure(null);
    const result = await run(remove, { ...proof.input, memberName });
    if (result.ok) {
      setDone(true);
      proof.setPassword("");
      leaveWithFreshPage("/login?accountDeleted=1", { queryClient, api });
      return;
    }
    setFailure(errorTextOf(result.error));
    proof.failed(result.error);
  }

  // Junto al botón que se acaba de pulsar o, si lo impide algo nuevo, encima de lo que hay que resolver.
  const error = failure ? (
    <p role="alert" className="text-sm text-danger" data-testid="account-delete-error">
      {failure}
    </p>
  ) : null;

  return (
    <div className="flex flex-col gap-4" data-testid="account-delete">
      <Link to="/account/security" className={linkClass}>
        {t("core.account.removal.back")}
      </Link>
      {check ? <Consequences check={check} /> : <QueryNote query={proof.check} />}
      {check && blocked ? (
        <>
          {error}
          <Blockers check={check} />
        </>
      ) : null}
      {check && !blocked ? (
        <Card title={t("core.account.removal.confirmTitle")}>
          <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="account-delete-form">
            {check.sharedHouseholds.length > 0 ? (
              <RadioGroupField<RemovedAccountName>
                legend={t("core.account.removal.nameLegend")}
                name="member-name"
                value={memberName}
                disabled={busy}
                onChange={setMemberName}
                options={[
                  { value: "keep", label: t("core.account.removal.nameKeep"), description: t("core.account.removal.nameKeepHint") },
                  { value: "anonymize", label: t("core.account.removal.nameAnonymize"), description: t("core.account.removal.nameAnonymizeHint") },
                ]}
              />
            ) : null}
            <IdentityProofField proof={proof} disabled={busy} />
            <CheckboxField
              label={t("core.account.removal.understood")}
              name="understood"
              checked={understood}
              disabled={busy}
              onChange={(event) => setUnderstood(event.target.checked)}
            />
            {error}
            <Button type="submit" variant="danger" className="self-start" disabled={busy || !understood || !proof.ready}>
              {t(busy ? "core.account.removal.deleting" : "core.account.removal.submit")}
            </Button>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
