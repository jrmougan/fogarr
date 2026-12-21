import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useInterventions } from "@fogarr/module-maintenance/client/use-interventions";
import { MAINTENANCE_INTERVENTION_KINDS } from "@fogarr/module-maintenance/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon, SelectField, TextField } from "@/ui";
import { AssetField } from "../components/fields";
import { InterventionRow } from "../components/intervention-row";
import { TabbedPage } from "../components/page";
import { PropertySelector, usePropertyScope } from "../components/property-scope";
import { compact, type HistorySearch } from "./search";
import { EmptyState, mayDo, PagedList, useFormat, useMemberName } from "../components/shared";

/** Historial (`/history`, RF-MAN-40 c): todos los trabajos, con filtros y el total de lo filtrado. */
export function HistoryPage({ household, search, onSearch }: { household: HouseholdView; search: HistorySearch; onSearch(next: HistorySearch): void }) {
  const t = useTranslations();
  const { money } = useFormat();
  const memberName = useMemberName(household.id);
  const set = (patch: { [K in keyof HistorySearch]?: HistorySearch[K] | undefined | "" }) => onSearch(compact({ ...search, ...patch }) as HistorySearch);
  const scope = usePropertyScope(household, search.propertyId, (propertyId) => set({ propertyId, assetId: undefined }));
  // Un intervalo al revés no da resultados: se dice en vez de enseñar una lista vacía.
  const reversed = Boolean(search.from && search.to && search.from > search.to);
  const list = useInterventions(
    household.id,
    {
      ...(scope.propertyId ? { propertyId: scope.propertyId } : {}),
      ...(search.assetId ? { assetId: search.assetId } : {}),
      ...(search.kind ? { kind: search.kind } : {}),
      ...(search.from ? { from: search.from } : {}),
      ...(search.to ? { to: search.to } : {}),
    },
    { enabled: !reversed },
  );
  const pages = list.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  // El total es el del filtro completo y viene en cada página; `null`, sin permiso para verlo.
  const total = pages[0];
  const filtered = Boolean(search.assetId || search.kind || search.from || search.to);
  const add = mayDo(household, "maintenance.intervention.create") ? (
    <Button asChild>
      <Link to="/h/$householdId/maintenance/interventions/new" params={{ householdId: household.id }} search={scope.propertyId ? { propertyId: scope.propertyId } : {}} data-testid="intervention-new">
        <Icon name="Plus" />
        {t("maintenance.work.new")}
      </Link>
    </Button>
  ) : null;
  return (
    <TabbedPage household={household} title={t("maintenance.tabs.history")} action={add} testId="history-page">
      <PropertySelector scope={scope} />
      <details className="rounded-card border border-border px-3" open={filtered || undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm">{t("maintenance.common.filters")}</summary>
        <div className="grid gap-3 pb-3 sm:grid-cols-2">
          {can(household, "maintenance.asset.read") ? <AssetField householdId={household.id} propertyId={scope.propertyId} value={search.assetId ?? ""} emptyLabel={t("maintenance.common.allAssets")} onChange={(assetId) => set({ assetId })} /> : null}
          <SelectField
            label={t("maintenance.work.kind")}
            value={search.kind ?? ""}
            options={[{ value: "", label: t("maintenance.history.allKinds") }, ...MAINTENANCE_INTERVENTION_KINDS.map((value) => ({ value, label: t(`maintenance.interventionKind.${value}`) }))]}
            onChange={(event) => set({ kind: MAINTENANCE_INTERVENTION_KINDS.find((value) => value === event.target.value) })}
          />
          <TextField label={t("maintenance.history.from")} type="date" value={search.from ?? ""} onChange={(event) => set({ from: event.target.value })} />
          <TextField label={t("maintenance.history.to")} type="date" value={search.to ?? ""} onChange={(event) => set({ to: event.target.value })} />
        </div>
      </details>
      {reversed ? (
        <p role="alert" className="text-sm text-danger">
          {t("maintenance.history.reversed")}
        </p>
      ) : (
        <>
          {total && total.totalCostCents !== null && items.length > 0 ? (
            <p className="text-sm" data-testid="history-total">
              {t("maintenance.history.total", { amount: money(total.totalCostCents, total.currency) })}
            </p>
          ) : null}
          <PagedList query={list} isEmpty={items.length === 0} empty={<EmptyState text={t(filtered ? "maintenance.history.noMatch" : "maintenance.history.empty")} testId="history-empty" />}>
            <ul className="flex flex-col gap-2">
              {items.map((intervention) => (
                <InterventionRow key={intervention.id} householdId={household.id} intervention={intervention} memberName={memberName} showProperty={scope.several} />
              ))}
            </ul>
          </PagedList>
        </>
      )}
    </TabbedPage>
  );
}
