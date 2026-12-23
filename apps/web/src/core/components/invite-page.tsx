import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useClaimInvite, useInvitePreview, useServerMeta } from "@fogarr/core/client";
import { api, errorStatus, failureText } from "@/core/api";
import { Button, Card } from "@/ui";
import { RegisterForm } from "./register-form";

const INVALID = ["revoked", "expired", "exhausted", "closed", "claimed"] as const;
type Invalid = (typeof INVALID)[number];
const isInvalid = (status: string): status is Invalid => (INVALID as readonly string[]).includes(status);

const CLAIM_REASONS: Record<string, Invalid> = {
  INVITE_REVOKED: "revoked",
  INVITE_EXPIRED: "expired",
  INVITE_EXHAUSTED: "exhausted",
  INVITE_CLOSED: "closed",
  MEMBER_ALREADY_CLAIMED: "claimed",
};

/** Quien acepte pasa a SER esa persona en el hogar. El nombre solo viaja con sesión. */
function ClaimNotice({ name }: { name: string | undefined }) {
  const t = useTranslations();
  return (
    <p className="rounded-card border border-danger p-3 text-sm font-medium wrap-anywhere" data-testid="invite-claim">
      {name === undefined ? t("core.invite.claimAnonymous") : t("core.invite.claimTakeover", { name })}
    </p>
  );
}

/**
 * Página pública de una invitación, `/i/{token}` (RF-NUC-47). Sin sesión solo se sabe si
 * el enlace sirve: se ofrece iniciar sesión o crear la cuenta. Crear la cuenta con el
 * enlace ya une al hogar (RF-NUC-10): tras iniciar sesión se entra directamente. Quien ya
 * tiene cuenta ve el hogar, quién invita y el rol, y confirma la unión con un botón
 * (RF-NUC-48): abrir el enlace nunca une a nadie por sí solo. Si el enlace vincula a un miembro
 * sin cuenta (RF-NUC-33), avisa antes de que se va a ocupar su ficha.
 */
export function InvitePage({ token, signedIn }: { token: string; signedIn: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const navigate = useNavigate();
  const preview = useInvitePreview(token);
  const meta = useServerMeta();
  const claim = useClaimInvite();
  const queryClient = useQueryClient();
  const data = preview.data;
  const claiming = data?.claim === true || data?.claimMember !== undefined;
  const claimName = data?.claimMember?.displayName;
  const closedPolicy = meta.data?.features.registration === "closed";

  function join(): void {
    if (claim.isPending) return;
    claim.mutate({ token }, { onSuccess: (output) => void navigate({ to: "/h/$householdId", params: { householdId: output.householdId }, replace: true }) });
  }

  /**
   * Tras registrarse e iniciar sesión: la cuenta nueva ya es miembro y entra en el hogar. Si
   * no lo es (el correo ya tenía cuenta), la página se recarga y pide confirmar la unión.
   */
  async function afterRegister(): Promise<void> {
    try {
      const fresh = await queryClient.fetchQuery(api.core.invites.preview.queryOptions({ input: { token }, staleTime: 0 }));
      if (fresh.alreadyMember && fresh.householdId) {
        await navigate({ to: "/h/$householdId", params: { householdId: fresh.householdId }, replace: true });
        return;
      }
    } catch {
      // La recarga de la ruta enseñará el error de la vista previa.
    }
    await router.invalidate();
  }

  const failure = (reason: "notFound" | Invalid) => (
    <>
      <p role="alert" className="text-sm text-danger" data-testid="invite-invalid" data-reason={reason}>
        {t(`core.invite.invalid.${reason}`)}
      </p>
      <Button asChild variant="secondary" className="self-start">
        <Link to="/">{t(signedIn ? "core.invite.goToHouseholds" : "core.invite.signInToJoin")}</Link>
      </Button>
    </>
  );

  let body;
  if (preview.isPending) {
    body = <p className="text-sm text-muted">{t("core.invite.checking")}</p>;
  } else if (preview.isError) {
    const status = errorStatus(preview.error);
    body =
      status === 404 || status === 400 ? (
        failure("notFound")
      ) : (
        <>
          <p role="alert" className="text-sm text-danger">
            {status === 429 ? t("core.auth.tooManyAttempts") : failureText(preview.error, t)}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void preview.refetch()}>
            {t("common.retry")}
          </Button>
        </>
      );
  } else if (data?.alreadyMember && data.householdId) {
    body = (
      <>
        <p className="text-sm" data-testid="invite-already-member">
          {t("core.invite.alreadyMember")}
        </p>
        <Button asChild className="self-start">
          <Link to="/h/$householdId" params={{ householdId: data.householdId }}>
            {t("core.invite.goToHousehold")}
          </Link>
        </Button>
      </>
    );
  } else if (data && isInvalid(data.status)) {
    body = failure(data.status);
  } else if (!signedIn) {
    body = (
      <>
        <p className="text-sm text-muted">{t(closedPolicy ? "core.invite.anonymousClosedIntro" : "core.invite.anonymousIntro")}</p>
        {claiming ? <ClaimNotice name={undefined} /> : null}
        <Button asChild variant="secondary" className="self-start">
          <Link to="/login" search={{ redirect: `/i/${token}` }}>
            {t("core.invite.signInToJoin")}
          </Link>
        </Button>
        {closedPolicy ? (
          <p className="text-sm text-muted">{t("core.auth.registrationClosed")}</p>
        ) : (
          <>
            <h2 className="text-base font-semibold">{t("core.auth.registerTitle")}</h2>
            <p className="text-sm text-muted">{t(claiming ? "core.invite.claimRegisterJoins" : "core.invite.registerJoins")}</p>
            <RegisterForm inviteToken={token} onSignedIn={afterRegister} />
          </>
        )}
      </>
    );
  } else {
    const claimReason = claim.isError ? CLAIM_REASONS[(claim.error as { code?: string }).code ?? ""] : undefined;
    body = (
      <>
        <p className="font-medium" data-testid="invite-household">
          {data?.invitedBy
            ? t("core.invite.invitedTo", { name: data.invitedBy, household: data.household?.name ?? "" })
            : t("core.invite.invitedToUnknown", { household: data?.household?.name ?? "" })}
        </p>
        {data?.household && data.role ? (
          <p className="text-sm text-muted" data-testid="invite-details">
            {t("core.invite.details", { type: t(`core.household.type.${data.household.type}`), role: t(`core.member.roles.${data.role}`) })}
          </p>
        ) : null}
        {claiming ? <ClaimNotice name={claimName} /> : null}
        {claim.isError ? (
          <p role="alert" className="text-sm text-danger" data-testid="invite-claim-error">
            {claimReason
              ? t(`core.invite.invalid.${claimReason}`)
              : errorStatus(claim.error) === 429
                ? t("core.auth.tooManyAttempts")
                : failureText(claim.error, t)}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <Button onClick={join} disabled={claim.isPending}>
            {claim.isPending ? t("core.invite.joining") : claiming ? t("core.invite.claimJoin", { name: claimName ?? t("core.invite.claimUnknown") }) : t("core.invite.join")}
          </Button>
          <Button asChild variant="secondary">
            <Link to="/households">{t("common.cancel")}</Link>
          </Button>
        </div>
      </>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6" data-testid="invite">
      <p className="text-lg font-bold text-primary">{t("core.brand.name")}</p>
      <Card>
        <h1 className="text-xl font-bold">{t("core.invite.pageTitle")}</h1>
        {body}
      </Card>
    </main>
  );
}
