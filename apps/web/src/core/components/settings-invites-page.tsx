import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useCreateInvite, useInvites, useRevokeInvite } from "@fogarr/core/client";
import type { Invite } from "@fogarr/core/contract";
import { canInviteWithRole, INVITE_DEFAULT_DAYS, INVITE_MAX_USES, INVITE_ROLES, type MemberRole } from "@fogarr/core/kernel";
import { errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, SelectField, TextField } from "@/ui";

const DAY_OPTIONS = [1, 7, 30] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * ¿Ve este miembro la sección de invitaciones? Por rol y no por el permiso efectivo: con el
 * hogar archivado `core.member.invite` desaparece, pero se sigue pudiendo listar y revocar
 * (RF-NUC-46). Es comodidad: quien decide es la API.
 */
export function canSeeInvites(household: HouseholdView): boolean {
  return household.type !== "PERSONAL" && canInviteWithRole(household.member.role as MemberRole, "MEMBER");
}

function CreateInviteForm({ household, onCreated }: { household: HouseholdView; onCreated(link: string): void }) {
  const t = useTranslations();
  const create = useCreateInvite();
  const roles = INVITE_ROLES.filter((role) => canInviteWithRole(household.member.role as MemberRole, role));
  const [role, setRole] = useState<(typeof INVITE_ROLES)[number]>("MEMBER");
  const [days, setDays] = useState<number>(INVITE_DEFAULT_DAYS);
  const [maxUses, setMaxUses] = useState("1");

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (create.isPending) return;
    create.mutate(
      { householdId: household.id, role, expiresAt: new Date(Date.now() + days * DAY_MS).toISOString(), maxUses: Number(maxUses) },
      { onSuccess: (invite) => onCreated(`${window.location.origin}/i/${invite.token}`) },
    );
  }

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
          options={DAY_OPTIONS.map((count) => ({ value: String(count), label: t("core.invite.days", { count }) }))}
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
        {create.isError ? (
          <p role="alert" className="text-sm text-danger">
            {errorText(create.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
        <Button type="submit" className="self-start" disabled={create.isPending}>
          {create.isPending ? t("core.invite.creating") : t("core.invite.create")}
        </Button>
      </form>
    </Card>
  );
}

/** El enlace recién creado: es la única vez que se ve el token. TODO(RF-NUC-49): enviarlo por correo. */
function CreatedLink({ link }: { link: string }) {
  const t = useTranslations();
  const [copied, setCopied] = useState(false);
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false); // sin permiso de portapapeles: el campo se puede seleccionar a mano
    }
  }
  return (
    <Card title={t("core.invite.linkTitle")}>
      <p className="text-sm text-muted">{t("core.invite.linkOnce")}</p>
      <TextField label={t("core.invite.link")} value={link} readOnly onFocus={(event) => event.target.select()} data-testid="invite-link" />
      <div className="flex items-center gap-3">
        <Button variant="secondary" onClick={() => void copy()}>
          {t("core.invite.copy")}
        </Button>
        <output className="text-sm text-muted">{copied ? t("core.invite.copied") : ""}</output>
      </div>
    </Card>
  );
}

/**
 * Invitaciones del hogar (RF-NUC-45 y RF-NUC-46): crear un enlace, que se copia y se envía
 * a mano, ver las creadas y revocarlas. El token solo se ve al crear.
 */
export function SettingsInvitesPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const format = useFormatter();
  const { data, isPending, isError } = useInvites(household.id);
  const revoke = useRevokeInvite();
  const [link, setLink] = useState<string | null>(null);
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
      {archived ? null : <CreateInviteForm household={household} onCreated={setLink} />}
      {link ? <CreatedLink key={link} link={link} /> : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold text-muted">{t("core.invite.listTitle")}</h2>
        {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {isError ? (
          <p role="alert" className="text-sm text-danger">
            {t("core.server.unreachable")}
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
                <span className="text-sm text-muted">
                  {t("core.invite.summary", {
                    role: t(`core.member.roles.${invite.role}`),
                    used: invite.usedCount,
                    max: invite.maxUses,
                    date: format.dateTime(new Date(invite.expiresAt), { dateStyle: "medium" }),
                  })}
                </span>
                {invite.createdBy ? <span className="text-sm text-muted">{t("core.invite.createdBy", { name: invite.createdBy.displayName })}</span> : null}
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
            {errorText(revoke.error) ?? t("core.server.unreachable")}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
