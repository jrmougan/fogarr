import { useTranslations } from "use-intl";
import { useServerMeta } from "@fogarr/core/client";
import { failureText } from "@/core/api";
import { Button, Card } from "@/ui";

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <span className="text-muted">{label}</span>
      <span data-testid={testId}>{value}</span>
    </div>
  );
}

/**
 * Estado del servidor leído de `GET /api/v1/meta` con el hook compartido `useServerMeta`:
 * el MISMO código de datos que la tarjeta equivalente de la aplicación
 * (`apps/mobile/src/core/components`).
 */
export function ServerStatusCard() {
  const t = useTranslations();
  const { data, isPending, isError, error, refetch } = useServerMeta();
  return (
    <Card title={t("core.server.title")}>
      {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {isError ? (
        <>
          <p role="alert" className="text-sm text-danger">
            {failureText(error, t)}
          </p>
          <Button variant="secondary" onClick={() => void refetch()}>
            {t("common.retry")}
          </Button>
        </>
      ) : null}
      {data ? (
        <>
          <Row label={t("core.server.instance")} value={data.instanceName} testId="instance-name" />
          <Row label={t("core.server.version")} value={data.serverVersion} />
          <Row label={t("core.server.apiRevision")} value={`v${data.api.version} · r${data.api.revision}`} />
        </>
      ) : null}
    </Card>
  );
}
