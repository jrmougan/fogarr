import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHouseholds } from "@fogarr/core/client";
import type { HouseholdSummary } from "@fogarr/core/contract";
import { Button, Icon } from "@/ui";
import { AppHeader } from "./app-header";
import { OfflineBanner } from "./offline-banner";

function HouseholdList({ title, items, testId }: { title: string; items: readonly HouseholdSummary[]; testId: string }) {
  const t = useTranslations();
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-muted">{title}</h2>
      <ul className="flex flex-col gap-2" data-testid={testId}>
        {items.map((household) => (
          <li key={household.id}>
            <Link
              to="/h/$householdId"
              params={{ householdId: household.id }}
              className="flex min-h-11 items-center gap-3 rounded-card border border-border bg-surface p-3 hover:bg-background"
            >
              <span aria-hidden="true" className="text-xl">
                {household.icon ?? <Icon name="House" />}
              </span>
              <span className="flex flex-1 flex-col">
                <span className="font-medium">{household.name}</span>
                <span className="text-sm text-muted">
                  {t(`core.household.type.${household.type}`)} · {t("core.household.memberCount", { count: household.memberCount })} ·{" "}
                  {t(`core.member.roles.${household.role}`)}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Selector de hogares (RF-NUC-23): los hogares en los que el usuario es miembro activo,
 * con los archivados aparte, y la entrada para crear uno.
 */
export function HouseholdsPage() {
  const t = useTranslations();
  const { data, isPending, isError, refetch } = useHouseholds();
  const items = data?.items ?? [];
  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <OfflineBanner />
      <AppHeader />
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4" data-testid="households">
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-bold">{t("core.household.selectorTitle")}</h1>
          <p className="text-sm text-muted">{t("core.household.selectorIntro")}</p>
        </header>
        {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {isError ? (
          <>
            <p role="alert" className="text-sm text-danger">
              {t("core.server.unreachable")}
            </p>
            <Button variant="secondary" onClick={() => void refetch()}>
              {t("common.retry")}
            </Button>
          </>
        ) : null}
        <HouseholdList title={t("core.household.activeSection")} items={items.filter((household) => household.status !== "ARCHIVED")} testId="households-active" />
        <HouseholdList title={t("core.household.archivedSection")} items={items.filter((household) => household.status === "ARCHIVED")} testId="households-archived" />
        <Button asChild className="self-start">
          <Link to="/households/new">
            <Icon name="Plus" />
            {t("core.household.create")}
          </Link>
        </Button>
      </main>
    </div>
  );
}
