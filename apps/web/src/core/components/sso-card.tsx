import { useState } from "react";
import { useTranslations } from "use-intl";
import { useUnlinkSso } from "@fogarr/core/client";
import type { AccountSecurity, SsoError } from "@fogarr/core/contract";
import { startSsoLink, type SsoStartResult } from "@/core/auth";
import { Button, Card } from "@/ui";
import { ProofForm } from "./proof-form";
import { useOneShot } from "./use-one-shot";

const START_FAILURE_KEYS = {
  ssoUnavailable: "core.sso.errors.unavailable",
  rateLimited: "core.sso.errors.rate_limited",
  unavailable: "core.server.unreachable",
  serverFailed: "core.server.failed",
} as const satisfies Record<Extract<SsoStartResult, { ok: false }>["reason"], string>;

/**
 * Vínculo con el proveedor de SSO (RF-NUC-16). Vincular lleva al proveedor y vuelve aquí;
 * desvincular pide la contraseña, que es con lo que se entrará después.
 */
export function SsoCard({ security, ssoError }: { security: AccountSecurity; ssoError: SsoError | null }) {
  const t = useTranslations();
  const unlink = useUnlinkSso();
  const { pending, run } = useOneShot();
  const [failure, setFailure] = useState<string | null>(ssoError ? t(`core.sso.errors.${ssoError}`) : null);
  const [leaving, setLeaving] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [unlinked, setUnlinked] = useState(false);
  const { linked } = security.sso;

  async function link(): Promise<void> {
    setLeaving(true);
    setFailure(null);
    setUnlinked(false);
    const result = await startSsoLink();
    if (!result.ok) setFailure(result.message ?? t(START_FAILURE_KEYS[result.reason]));
    setLeaving(false);
  }

  return (
    <Card title={t("core.sso.title")}>
      <div className="flex flex-col gap-3" data-testid="sso" data-linked={linked}>
        <p className="text-sm text-muted">{t(linked ? "core.sso.linked" : "core.sso.notLinked")}</p>
        {failure ? (
          <p role="alert" className="text-sm text-danger" data-testid="sso-error">
            {failure}
          </p>
        ) : null}
        {unlinked ? <output className="text-sm text-muted">{t("core.sso.unlinked")}</output> : null}
        {!linked ? (
          <Button className="self-start" disabled={leaving} onClick={() => void link()}>
            {leaving ? t("core.sso.leaving") : t("core.sso.link")}
          </Button>
        ) : !security.hasPassword ? (
          <p className="text-sm" data-testid="sso-no-password">
            {t("core.sso.noPassword")}
          </p>
        ) : unlinking ? (
          <ProofForm
            intro={t("core.sso.unlinkIntro")}
            submitLabel={t("core.sso.unlinkConfirm")}
            danger
            pending={pending}
            onCancel={() => setUnlinking(false)}
            onSubmit={async ({ password }) => {
              const result = await run(unlink, { password });
              if (!result.ok) return result.error;
              setUnlinking(false);
              setUnlinked(true);
              return null;
            }}
          />
        ) : (
          <Button
            variant="secondary"
            className="self-start"
            onClick={() => {
              setFailure(null);
              setUnlinking(true);
            }}
          >
            {t("core.sso.unlink")}
          </Button>
        )}
      </div>
    </Card>
  );
}
