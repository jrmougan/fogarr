import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { ATTACHMENT_QUOTA_MAX_MB } from "@fogarr/core/kernel";
import { errorText } from "@/core/api";
import { Button, cn } from "@/ui";

const code = (chunks: ReactNode) => <code className="wrap-anywhere text-text">{chunks}</code>;

/** Texto con órdenes o variables entre `<code>` y sus valores. */
export function RichText({ id, values = {} }: { id: string; values?: Record<string, string | number> }) {
  const t = useTranslations();
  return <>{t.rich(id, { ...values, code })}</>;
}

/** Error de una petición, con el texto del servidor si lo hay. */
export function ErrorNote({ error, testId }: { error: unknown; testId?: string }) {
  const t = useTranslations();
  return (
    <p role="alert" className="text-sm text-danger" data-testid={testId}>
      {errorText(error) ?? t("core.server.unreachable")}
    </p>
  );
}

/** Carga o fallo de una consulta que aún no tiene datos. */
export function QueryNote({ query }: { query: { isPending: boolean; isError: boolean; error: unknown; refetch(): unknown } }) {
  const t = useTranslations();
  if (query.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
  if (!query.isError) return null;
  return (
    <>
      <ErrorNote error={query.error} />
      <Button variant="secondary" className="self-start" onClick={() => void query.refetch()}>
        {t("common.retry")}
      </Button>
    </>
  );
}

/** «Ver más» de una lista paginada. */
export function LoadMore({ query }: { query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage(): unknown } }) {
  const t = useTranslations();
  if (!query.hasNextPage) return null;
  return (
    <Button variant="secondary" className="self-center" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
      {t(query.isFetchingNextPage ? "core.admin.loadingMore" : "core.admin.loadMore")}
    </Button>
  );
}

/** Pareja de dato y valor; dentro de un `<dl>`. */
export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 border-b border-border py-2 last:border-b-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="min-w-0 text-sm wrap-anywhere">{children}</dd>
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "danger"; children: ReactNode }) {
  return <span className={cn("rounded-full border px-2 py-0.5 text-xs", tone === "danger" ? "border-danger text-danger" : "border-border text-muted")}>{children}</span>;
}

/** Cuota escrita a mano: `null` si está vacía, `undefined` si no vale. */
export function parseQuotaMb(text: string): number | null | undefined {
  const value = text.trim();
  if (value === "") return null;
  if (!/^\d+$/.test(value)) return undefined;
  const megabytes = Number(value);
  return megabytes >= 1 && megabytes <= ATTACHMENT_QUOTA_MAX_MB ? megabytes : undefined;
}

export function QuotaInvalid() {
  const t = useTranslations();
  return (
    <p role="alert" className="text-sm text-danger">
      {t("core.admin.quota.invalid", { max: ATTACHMENT_QUOTA_MAX_MB })}
    </p>
  );
}
