import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useCreateInvite, useInvites, useRevokeInvite, useServerMeta } from "@fogarr/core/client";
import type { Invite } from "@fogarr/core/contract";
import { canInviteWithRole, INVITE_DEFAULT_DAYS, INVITE_MAX_USES, INVITE_ROLES, type MemberRole } from "@fogarr/core/kernel";
import { failureText, retryAfterMinutes } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, SelectField, TextField } from "@/ui";
import { INVITE_DAY_OPTIONS, inviteExpiry, inviteUrl } from "./claim-member-dialog";
import { InviteLinkField } from "./invite-link-field";

/** Lo que se enseña una sola vez tras crear; `email`, si se pidió enviarla. */
interface CreatedInvite {
  link: string;
  email: string | null;
  sent: boolean;
}

/**
 * ¿Ve este miembro la sección de invitaciones? Por rol y no por el permiso efectivo: con el
 * hogar archivado `core.member.invite` desaparece, pero se sigue pudiendo listar y revocar
 * (RF-NUC-46). Es comodidad: quien decide es la API.
 */
export function canSeeInvites(household: HouseholdView): boolean {
  return household.type !== "PERSONAL" && canInviteWithRole(household.member.role as MemberRole, "MEMBER");
}

function CreateInviteForm({ household, onCreated }: { household: HouseholdView; onCreated(invite: CreatedInvite): void }) {
  const t = useTranslations();
  const create = useCreateInvite();
  const meta = useServerMeta();
  const mail = meta.data?.features.mail === true;
  const roles = INVITE_ROLES.filter((role) => canInviteWithRole(household.member.role as MemberRole, role));
  const [role, setRole] = useState<(typeof INVITE_ROLES)[number]>("MEMBER");
  const [days, setDays] = useState<number>(INVITE_DEFAULT_DAYS);
  const [maxUses, setMaxUses] = useState("1");
  const [email, setEmail] = useState("");

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    const to = mail ? email.trim() : "";
    create.mutate(
      { householdId: household.id, role, expiresAt: inviteExpiry(days), maxUses: Number(maxUses), ...(to ? { email: to } : {}) },
      {
        onSuccess: (invite) => {
          setEmail("");
          onCreated({ link: inviteUrl(invite.token), email: to || null, sent: invite.emailSent === true });
        },
      },
    );
  }

  const wait = retryAfterMinutes(create.error);
  return (
    <Card title={t("core.invite.createTitle")}>
      <form className="flex flex-col gap-3" onSubmit={submit} data-testid="invite-create">
        <SelectField
          label={t("core.invite.role")}
          value={role}
          onChange={(event) => setRole(event.target.value as (typeof INVITE_ROLES)[number])}
          options={roles.map((value) => ({ value, label: t(`core.member.roles.${value}`) }))}
        />
        <SelectField
          label={t("core.invite.expiresIn")}
          value={String(days)}
          onChange={(event) => setDays(Number(event.target.value))}
          options={INVITE_DAY_OPTIONS.map((count) => ({ value: String(count), label: t("core.invite.days", { count }) }))}
        />
        <TextField
          label={t("core.invite.maxUses")}
          type="number"
          inputMode="numeric"
          min={1}
          max={INVITE_MAX_USES}
          step={1}
          required
          value={maxUses}
          onChange={(event) => setMaxUses(event.target.value)}
        />
        {mail ? (
          <TextField
            label={t("core.invite.email")}
            hint={t("core.invite.emailHint")}
            type="email"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        ) : null}
        {create.isError ? (
          <p role="alert" className="text-sm text-danger">
            {wait !== null && create.variables?.email ? t("core.invite.emailWait", { minutes: wait }) : failureText(create.error, t)}
          </p>
        ) : null}
        <Button type="submit" className="self-start" disabled={create.isPending}>
          {create.isPending ? t("core.invite.creating") : t("core.invite.create")}
        </Button>
      </form>
    </Card>
  );
}

/** El enlace recién creado, se haya enviado o no (RF-NUC-49): es la única vez que se ve el token. */
function CreatedLink({ link, email, sent }: CreatedInvite) {
  const t = useTranslations();
  return (
    <Card title={t("core.invite.linkTitle")}>
      {email ? (
        <p role={sent ? "status" : "alert"} className={sent ? "text-sm font-medium" : "text-sm text-danger"} data-testid="invite-email">
          {sent ? t("core.invite.emailSent", { email }) : t("core.invite.emailFailed")}
        </p>
      ) : null}
      <p className="text-sm text-muted">{t("core.invite.linkOnce")}</p>
      <InviteLinkField link={link} />
    </Card>
  );
}

/**
 * Invitaciones del hogar (RF-NUC-45 y RF-NUC-46): crear un enlace, que se copia y se envía
 * a mano o por correo (RF-NUC-49), ver las creadas y revocarlas. El token solo se ve al crear.
 */
export function SettingsInvitesPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const format = useFormatter();
  const { data, isPending, isError, error } = useInvites(household.id);
  const revoke = useRevokeInvite();
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [target, setTarget] = useState<Invite | null>(null);
  const archived = household.status !== "ACTIVE";
  const items = data?.items ?? [];

  function close(): void {
    setTarget(null);
    revoke.reset();
  }

  return (
    <div className="flex flex-col gap-4" data-testid="settings-invites">
      <p className="text-sm text-muted">{t(archived ? "core.invite.archivedNotice" : "core.invite.intro")}</p>
      {archived ? null : <CreateInviteForm household={household} onCreated={setCreated} />}
      {created ? <CreatedLink key={created.link} {...created} /> : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-muted">{t("core.invite.listTitle")}</h2>
        {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {isError ? (
          <p role="alert" className="text-sm text-danger">
            {failureText(error, t)}
          </p>
        ) : null}
        {data && items.length === 0 ? <p className="text-sm text-muted">{t("core.invite.empty")}</p> : null}
        <ul className="flex flex-col gap-2" data-testid="invites-list">
          {items.map((invite) => (
            <li key={invite.id} className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3" data-invite={invite.tokenPrefix} data-status={invite.status}>
              <span className="flex flex-1 flex-col">
                <span className="font-medium">
                  <code>{invite.tokenPrefix}…</code> · {t(`core.invite.status.${invite.status}`)}
                </span>
                {invite.claimMember ? (
                  <span className="text-sm font-medium" data-testid="invite-claim-for">
                    {t("core.invite.claimFor", { name: invite.claimMember.displayName })}
                  </span>
                ) : null}
                <span className="text-sm text-muted">
                  {t("core.invite.summary", {
                    role: t(`core.member.roles.${invite.role}`),
                    used: invite.usedCount,
                    max: invite.maxUses,
                    date: format.dateTime(new Date(invite.expiresAt), { dateStyle: "medium" }),
                  })}
                </span>
                {invite.createdBy ? <span className="text-sm text-muted">{t("core.invite.createdBy", { name: invite.createdBy.displayName })}</span> : null}
                {invite.sentToEmail ? <span className="text-sm wrap-anywhere text-muted">{t("core.invite.emailSent", { email: invite.sentToEmail })}</span> : null}
              </span>
              {invite.status === "VALID" && canInviteWithRole(household.member.role as MemberRole, invite.role) ? (
                <Button variant="secondary" onClick={() => setTarget(invite)} aria-label={t("core.invite.revokeOf", { prefix: invite.tokenPrefix })}>
                  {t("core.invite.revoke")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
      <ConfirmDialog
        open={target !== null}
        title={t("core.invite.revokeTitle", { prefix: target?.tokenPrefix ?? "" })}
        confirmLabel={t("core.invite.revoke")}
        cancelLabel={t("common.cancel")}
        danger
        pending={revoke.isPending}
        onCancel={close}
        onConfirm={() => {
          if (target) revoke.mutate({ householdId: household.id, inviteId: target.id }, { onSuccess: close });
        }}
      >
        <p>{t("core.invite.revokeBody")}</p>
        {revoke.isError ? (
          <p role="alert" className="text-danger">
            {failureText(revoke.error, t)}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
