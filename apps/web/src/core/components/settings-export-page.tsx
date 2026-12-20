import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { householdExportPath, isExportInProgress, useHouseholdExport, useRequestHouseholdExport } from "@fogarr/core/client";
import type { HouseholdExport } from "@fogarr/core/contract";
import { apiUrl, errorCode, errorText } from "@/core/api";
import type { HouseholdView, WebRegistry } from "@/core/household";
import { Button, Card, ConfirmDialog } from "@/ui";

const MB = 1_000_000;

/** Titular de cada estado; uno que esta web no conoce tiene el suyo. */
function headlineKey(current: HouseholdExport | null) {
  switch (current?.status) {
    case undefined:
      return "core.export.none";
    case "PENDING":
    case "RUNNING":
      return "core.export.inProgress";
    case "READY":
      return "core.export.ready";
    case "FAILED":
      return "core.export.failed";
    case "EXPIRED":
      return "core.export.expired";
    default:
      return "core.export.unknown";
  }
}

function failureKey(code: string | null) {
  return code === "NO_SPACE" || code === "NOT_ALLOWED" ? (`core.export.failure.${code}` as const) : "core.export.failure.other";
}

/** Espera que pide un 429, en segundos, o `null`. */
function retryAfterSeconds(error: unknown): number | null {
  const seconds = (error as { data?: { retryAfterSeconds?: unknown } | null } | null)?.data?.retryAfterSeconds;
  return typeof seconds === "number" ? seconds : null;
}

/** La exportación lista: su descarga o, si la pidió otra persona, de quién es. */
function ReadyExport({ householdId, current, nameOf }: { householdId: string; current: HouseholdExport; nameOf(moduleId: string): string }) {
  const t = useTranslations();
  const format = useFormatter();
  const size = current.sizeBytes;
  return (
    <>
      {current.missingModules.length > 0 ? (
        <div className="rounded-card border border-danger p-3 text-sm" data-testid="export-incomplete">
          <p className="font-medium text-danger">{t("core.export.incompleteTitle")}</p>
          <p>{t("core.export.incompleteBody", { modules: format.list(current.missingModules.map(nameOf)) })}</p>
        </div>
      ) : null}
      <p className="text-sm text-muted">
        {[
          size === null
            ? null
            : t("core.export.size", { size: format.number(size / (size < MB ? 1_000 : MB), { style: "unit", unit: size < MB ? "kilobyte" : "megabyte", maximumFractionDigits: 1 }) }),
          current.expiresAt ? t("core.export.expires", { date: format.dateTime(new Date(current.expiresAt), { dateStyle: "long", timeStyle: "short" }) }) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {current.canDownload ? (
        <>
          <p className="text-sm text-muted">{t("core.export.onlyYou")}</p>
          <a
            href={apiUrl(householdExportPath(householdId, current.id))}
            download
            data-testid="export-download"
            className="inline-flex min-h-11 items-center self-start rounded-card bg-primary px-4 font-medium text-on-primary hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {t("core.export.download")}
          </a>
        </>
      ) : (
        <p className="text-sm" data-testid="export-other">
          {current.requestedBy ? t("core.export.readyOther", { name: current.requestedBy.displayName }) : t("core.export.readyOtherUnknown")}
        </p>
      )}
    </>
  );
}

/**
 * Exportación del hogar a un ZIP (RF-NUC-134): qué lleva, pedirla, seguir su estado (sondeo
 * mientras se prepara) y descargarla. Solo la descarga quien la pidió, y pedir otra sustituye
 * a la que haya: con una lista, se confirma antes. Funciona también con el hogar archivado.
 */
export function SettingsExportPage({ household, registry }: { household: HouseholdView; registry: WebRegistry }) {
  const t = useTranslations();
  const query = useHouseholdExport(household.id);
  const request = useRequestHouseholdExport();
  const [confirming, setConfirming] = useState(false);
  const loaded = query.data !== undefined;
  const current = query.data?.export ?? null;
  const inProgress = isExportInProgress(current);
  const ready = current?.status === "READY";
  const nameOf = (moduleId: string) => {
    const descriptor = registry.descriptors.find((candidate) => candidate.id === moduleId);
    return descriptor ? t(descriptor.nameKey) : moduleId;
  };

  function prepare(): void {
    request.mutate({ householdId: household.id }, { onSettled: () => setConfirming(false) });
  }

  function requestError(): string {
    const wait = errorCode(request.error) === "RATE_LIMITED" ? retryAfterSeconds(request.error) : null;
    if (wait !== null) return t("core.export.rateLimited", { minutes: Math.max(1, Math.ceil(wait / 60)) });
    return errorText(request.error) ?? t("core.server.unreachable");
  }

  return (
    <div className="flex flex-col gap-3" data-testid="settings-export">
      <Card title={t("core.export.title")}>
        <p className="text-sm text-muted">{t("core.export.intro")}</p>
        <h3 className="text-sm font-semibold">{t("core.export.includesTitle")}</h3>
        <ul className="list-disc pl-5 text-sm text-muted">
          <li>{t("core.export.includesCore")}</li>
          <li>{t("core.export.includesModules")}</li>
          <li>{t("core.export.includesFiles")}</li>
        </ul>
        <h3 className="text-sm font-semibold">{t("core.export.excludesTitle")}</h3>
        <ul className="list-disc pl-5 text-sm text-muted">
          <li>{t("core.export.excludesLists")}</li>
          <li>{t("core.export.excludesSecrets")}</li>
        </ul>
      </Card>
      <Card title={t("core.export.statusTitle")}>
        {/* Siempre montado: un lector de pantalla anuncia el cambio de estado. */}
        <output className="font-medium" aria-live="polite" data-testid="export-status" data-status={current?.status ?? "NONE"}>
          {loaded ? t(headlineKey(current)) : query.isPending ? t("common.loading") : ""}
        </output>
        {inProgress ? <p className="text-sm text-muted">{t("core.export.inProgressHint")}</p> : null}
        {ready ? <ReadyExport householdId={household.id} current={current} nameOf={nameOf} /> : null}
        {current?.status === "FAILED" ? (
          <p className="text-sm text-danger" data-testid="export-failure">
            {t(failureKey(current.failureCode))}
          </p>
        ) : null}
        {current?.status === "EXPIRED" ? <p className="text-sm text-muted">{t("core.export.expiredHint")}</p> : null}
        {query.isError ? (
          <>
            <p role="alert" className="text-sm text-danger">
              {errorText(query.error) ?? t("core.server.unreachable")}
            </p>
            <Button variant="secondary" className="self-start" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </Button>
          </>
        ) : null}
        {/* El 409 deja de ser cierto en cuanto la otra termina. */}
        {request.isError && (inProgress || errorCode(request.error) !== "EXPORT_IN_PROGRESS") ? (
          <p role="alert" className="text-sm text-danger" data-testid="export-request-error">
            {requestError()}
          </p>
        ) : null}
        {loaded && !inProgress ? (
          <Button
            variant={ready ? "secondary" : "primary"}
            className="self-start"
            disabled={request.isPending}
            onClick={() => (ready ? setConfirming(true) : prepare())}
            data-testid="export-request"
          >
            {t(ready ? "core.export.requestAnother" : "core.export.request")}
          </Button>
        ) : null}
      </Card>
      <ConfirmDialog
        open={confirming}
        title={t("core.export.replaceTitle")}
        confirmLabel={t("core.export.requestAnother")}
        cancelLabel={t("common.cancel")}
        danger
        pending={request.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={prepare}
      >
        <p>
          {current && !current.canDownload && current.requestedBy
            ? t("core.export.replaceBodyOther", { name: current.requestedBy.displayName })
            : t("core.export.replaceBody")}
        </p>
      </ConfirmDialog>
    </div>
  );
}
