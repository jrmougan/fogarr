import { useState } from "react";
import { useTranslations } from "use-intl";
import { useCreateInvite } from "@fogarr/core/client";
import type { Member } from "@fogarr/core/contract";
import { canInviteWithRole, INVITE_DEFAULT_DAYS, type MemberRole } from "@fogarr/core/kernel";
import { can, type HouseholdView } from "@/core/household";
import { ConfirmDialog, SelectField } from "@/ui";
import { ErrorNote } from "./admin-parts";
import { InviteLinkField } from "./invite-link-field";

export const INVITE_DAY_OPTIONS = [1, 7, 30] as const;

/** Cuándo caduca una invitación que se crea ahora. */
export const inviteExpiry = (days: number): string => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

export const inviteUrl = (token: string): string => `${window.location.origin}/i/${token}`;

/** ¿Puede este miembro dar una cuenta a `member`? Solo a quien sigue en el hogar y no la tiene. */
export function canClaimFor(household: HouseholdView, member: Member): boolean {
  return (
    household.type !== "PERSONAL" &&
    household.status === "ACTIVE" &&
    member.status === "ACTIVE" &&
    !member.hasAccount &&
    can(household, "core.member.invite") &&
    canInviteWithRole(household.member.role as MemberRole, member.role)
  );
}

/**
 * Vincular una cuenta a un miembro sin cuenta (RF-NUC-33): quien acepte el enlace pasa a ser esa
 * persona. El enlace vive solo en este diálogo y se ve una vez.
 */
export function ClaimMemberDialog({ household, member, onClose }: { household: HouseholdView; member: Member | null; onClose(): void }) {
  const t = useTranslations();
  const create = useCreateInvite();
  const [days, setDays] = useState<number>(INVITE_DEFAULT_DAYS);
  const [link, setLink] = useState<string | null>(null);
  const name = member?.displayName ?? "";

  function close(): void {
    setLink(null);
    setDays(INVITE_DEFAULT_DAYS);
    create.reset();
    onClose();
  }

  if (link !== null) {
    return (
      <ConfirmDialog open={member !== null} title={t("core.member.claimTitle", { name })} cancelLabel={t("core.member.claimDone")} onCancel={close}>
        <output>{t("core.member.claimOnce", { name })}</output>
        <InviteLinkField link={link} />
      </ConfirmDialog>
    );
  }
  return (
    <ConfirmDialog
      open={member !== null}
      title={t("core.member.claimTitle", { name })}
      confirmLabel={t(create.isPending ? "core.invite.creating" : "core.member.claimCreate")}
      cancelLabel={t("common.cancel")}
      pending={create.isPending}
      onCancel={close}
      onConfirm={() => {
        if (!member) return;
        create.mutate(
          { householdId: household.id, claimMemberId: member.id, expiresAt: inviteExpiry(days) },
          {
            onSuccess: (invite) => {
              setLink(inviteUrl(invite.token));
              create.reset(); // la respuesta lleva el token: que no quede en la mutación
            },
          },
        );
      }}
    >
      <p>{t("core.member.claimBody", { name })}</p>
      <p className="font-medium text-text">{t("core.member.claimWarning", { name })}</p>
      <SelectField
        label={t("core.invite.expiresIn")}
        value={String(days)}
        onChange={(event) => setDays(Number(event.target.value))}
        options={INVITE_DAY_OPTIONS.map((count) => ({ value: String(count), label: t("core.invite.days", { count }) }))}
      />
      {create.isError ? <ErrorNote error={create.error} testId="claim-member-error" /> : null}
    </ConfirmDialog>
  );
}
