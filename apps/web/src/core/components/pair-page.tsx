import { useState } from "react";
import { useTranslations } from "use-intl";
import { useCreatePairing, useServerMeta } from "@fogarr/core/client";
import { buildPairReturnUrl } from "@fogarr/core/kernel";
import { errorText } from "@/core/api";
import type { Session } from "@/core/auth";
import { readPairRequest } from "@/core/devices";
import { Button, Card } from "@/ui";

/**
 * Consentimiento del emparejamiento iniciado desde el móvil (RF-NUC-153, `/pair`). Exige
 * sesión (la guarda de `_app` manda antes a `/login` y vuelve aquí), enseña QUÉ dispositivo
 * se va a vincular y con qué cuenta, y no hace nada hasta que el usuario pulsa «Vincular»:
 * abrir la página no crea ningún código. Al confirmar pide el código con la sesión y el
 * reto PKCE y devuelve el control a la aplicación en `fogarr://pair?code=…&state=…`, que
 * es el ÚNICO destino posible: está fijo en el código, no se lee de la URL ni lo da el
 * servidor. El código solo sirve con el verificador que guarda la aplicación.
 */
export function PairPage({ session, search }: { session: Session; search: string }) {
  const t = useTranslations();
  const meta = useServerMeta();
  const create = useCreatePairing();
  const [request] = useState(() => readPairRequest(search));
  const [returnUrl, setReturnUrl] = useState<string | null>(null);
  const [canceled, setCanceled] = useState(false);

  function confirm(): void {
    if (!request || create.isPending || returnUrl) return;
    create.mutate(
      { codeChallenge: request.challenge, codeChallengeMethod: "S256", deviceName: request.device, platform: request.platform },
      {
        onSuccess: (created) => {
          const target = buildPairReturnUrl(created.code, request.state);
          setReturnUrl(target);
          window.location.assign(target);
        },
      },
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 p-4" data-testid="pair">
      <h1 className="text-xl font-bold">{t("core.pair.title")}</h1>
      {!request ? (
        <Card title={t("core.pair.invalidTitle")}>
          <p role="alert" className="text-sm text-danger" data-testid="pair-invalid">
            {t("core.pair.invalid")}
          </p>
        </Card>
      ) : canceled ? (
        <output className="text-sm text-muted" data-testid="pair-canceled">
          {t("core.pair.canceled")}
        </output>
      ) : returnUrl ? (
        <Card>
          <output className="text-sm" data-testid="pair-done">
            {t("core.pair.done")}
          </output>
          <p className="text-sm text-muted">{t("core.pair.openAppHint")}</p>
          <a href={returnUrl} className="self-start font-medium text-primary underline" data-testid="pair-open-app">
            {t("core.pair.openApp")}
          </a>
        </Card>
      ) : (
        <Card title={t("core.pair.question", { device: request.device })}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted">{t("core.pair.device")}</dt>
            <dd data-testid="pair-device">
              {request.device} · {t(`core.devices.platforms.${request.platform}`)}
            </dd>
            <dt className="text-muted">{t("core.pair.account")}</dt>
            <dd data-testid="pair-account">
              {session.name}
              {session.email ? ` (${session.email})` : ""}
            </dd>
            <dt className="text-muted">{t("core.pair.server")}</dt>
            <dd data-testid="pair-server">
              {meta.data ? `${meta.data.instanceName} · ` : ""}
              {window.location.host}
            </dd>
          </dl>
          <p className="text-sm text-muted">{t("core.pair.warning")}</p>
          {create.isError ? (
            <p role="alert" className="text-sm text-danger" data-testid="pair-error">
              {errorText(create.error) ?? t("core.server.unreachable")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <Button onClick={confirm} disabled={create.isPending} data-testid="pair-confirm">
              {create.isPending ? t("core.pair.confirming") : t("core.pair.confirm")}
            </Button>
            <Button variant="secondary" onClick={() => setCanceled(true)} disabled={create.isPending} data-testid="pair-cancel">
              {t("core.pair.cancel")}
            </Button>
          </div>
        </Card>
      )}
    </main>
  );
}
