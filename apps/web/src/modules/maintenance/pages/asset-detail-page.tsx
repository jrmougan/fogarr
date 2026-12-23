import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useAsset, useAssetHistory, useUpdateAsset } from "@fogarr/module-maintenance/client/use-assets";
import { MAINTENANCE_ASSET_KINDS, MAINTENANCE_ASSET_STATUSES, type Asset } from "@fogarr/module-maintenance/domain/types";
import { ActivityTimeline, AllocatedCosts, DocumentList, useToday } from "@/core/components";
import { can, type HouseholdView, type WebRegistry } from "@/core/household";
import { Card, SelectField } from "@/ui";
import { AssetActions, ReplaceAssetForm } from "../components/asset-actions";
import { LinkedFiles } from "../components/files";
import { InterventionRow } from "../components/intervention-row";
import { IssueRow } from "../components/issue-row";
import { ChildPage } from "../components/page";
import { ASSET_TABS, type AssetTab } from "./search";
import { actionLinkClass, Badge, ContactLine, DataRow, EmptyState, ErrorNote, linkClass, Loaded, mayDo, PagedList, useFormat, useMemberName } from "../components/shared";
import { TaskRow } from "../components/task-row";
import { useEnumLabel } from "../components/task-text";
import { useTaskActions } from "../components/use-task-actions";
import { WarrantiesSection } from "../components/warranties-section";
import { WarrantyBadge } from "../components/warranty-badge";

const NOT_RETIRED = MAINTENANCE_ASSET_STATUSES.filter((status) => status !== "RETIRED");

function AssetLink({ householdId, asset }: { householdId: string; asset: { id: string; name: string } }) {
  return (
    <Link to="/h/$householdId/maintenance/assets/$assetId" params={{ householdId, assetId: asset.id }} className={linkClass}>
      {asset.name}
    </Link>
  );
}

function Summary({ household, asset }: { household: HouseholdView; asset: Asset }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date, money } = useFormat();
  const update = useUpdateAsset();
  const target = { householdId: household.id, assetId: asset.id };
  const entity = { refModule: "maintenance", refType: "asset", refId: asset.id } as const;
  const writable = mayDo(household, "maintenance.asset.update");
  return (
    <>
      <Card>
        <LinkedFiles household={household} entity={entity} fileRole="photo" accept="image" label={t("maintenance.files.addPhoto")} writable={writable} onAdd={(photoAttachmentIds) => update.mutateAsync({ ...target, photoAttachmentIds })} />
        <dl className="flex flex-col gap-2">
          <DataRow label={t("maintenance.assets.category")}>{asset.categoryName}</DataRow>
          <DataRow label={t("maintenance.assets.kind")}>{label("assetKind", asset.kind, MAINTENANCE_ASSET_KINDS)}</DataRow>
          <DataRow label={t("maintenance.common.room")}>{asset.roomName}</DataRow>
          <DataRow label={t("maintenance.common.property")}>{asset.propertyName}</DataRow>
          <DataRow label={t("maintenance.assets.brand")}>{asset.brand}</DataRow>
          <DataRow label={t("maintenance.assets.model")}>{asset.model}</DataRow>
          <DataRow label={t("maintenance.assets.serial")}>{asset.serialNumber}</DataRow>
          <DataRow label={t("maintenance.assets.purchaseDate")}>{asset.purchaseDate ? date(asset.purchaseDate) : null}</DataRow>
          <DataRow label={t("maintenance.assets.price")}>{asset.purchasePriceCents === null ? null : money(asset.purchasePriceCents, asset.currency)}</DataRow>
          <DataRow label={t("maintenance.assets.purchasedFrom")}>{asset.purchasedFrom}</DataRow>
          <DataRow label={t("maintenance.assets.service")}>{asset.contact ? <ContactLine household={household} contact={asset.contact} /> : null}</DataRow>
          <DataRow label={t("maintenance.assets.installedOn")}>{asset.installedOn ? date(asset.installedOn) : null}</DataRow>
          <DataRow label={t("maintenance.assets.expectedLife")}>{asset.expectedLifeYears ? t("maintenance.assets.years", { years: asset.expectedLifeYears }) : null}</DataRow>
          <DataRow label={t("maintenance.assets.manualUrl")}>
            {asset.manualUrl ? (
              <a href={asset.manualUrl} target="_blank" rel="noopener noreferrer" className={`${linkClass} break-all`}>
                {asset.manualUrl}
              </a>
            ) : null}
          </DataRow>
          {asset.specs.map((spec, index) => (
            <DataRow key={`${index}-${spec.label}`} label={spec.label}>
              {spec.value}
            </DataRow>
          ))}
          <DataRow label={t("maintenance.assets.replaces")}>{asset.replaces ? <AssetLink householdId={household.id} asset={asset.replaces} /> : null}</DataRow>
          <DataRow label={t("maintenance.assets.replacedBy")}>{asset.replacedBy ? <AssetLink householdId={household.id} asset={asset.replacedBy} /> : null}</DataRow>
          <DataRow label={t("maintenance.assets.retiredOn")}>{asset.retiredOn ? [date(asset.retiredOn), asset.retiredReason].filter(Boolean).join(" · ") : null}</DataRow>
          <DataRow label={t("maintenance.common.notes")}>{asset.notes}</DataRow>
        </dl>
        {writable && asset.status !== "RETIRED" ? (
          <SelectField
            label={t("maintenance.assets.status")}
            value={asset.status}
            disabled={update.isPending}
            options={NOT_RETIRED.map((value) => ({ value, label: t(`maintenance.assetStatus.${value}`) }))}
            onChange={(event) => {
              const status = NOT_RETIRED.find((value) => value === event.target.value);
              if (status) update.mutate({ ...target, status });
            }}
          />
        ) : null}
        <ErrorNote error={update.error} />
      </Card>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("maintenance.files.invoice")}</h2>
        <LinkedFiles household={household} entity={entity} fileRole="invoice" label={t("maintenance.files.addInvoice")} writable={writable} onAdd={(invoiceAttachmentIds) => update.mutateAsync({ ...target, invoiceAttachmentIds })} />
      </section>
      <WarrantiesSection household={household} asset={asset} />
      {asset.costs && asset.costs.byYear.length > 0 ? (
        <Card>
          <h2 className="font-semibold">{t("maintenance.assets.spent")}</h2>
          <p className="text-lg tabular-nums" data-testid="asset-total">
            {money(asset.costs.totalCents, asset.costs.currency)}
          </p>
          <dl className="flex flex-col gap-1">
            {asset.costs.byYear.map((entry) => (
              <DataRow key={entry.year} label={String(entry.year)}>
                {money(entry.totalCents, asset.costs?.currency ?? asset.currency)}
              </DataRow>
            ))}
          </dl>
        </Card>
      ) : null}
      {can(household, "maintenance.intervention.readCosts") ? (
        <AllocatedCosts household={household} subject={{ moduleId: "maintenance", entityType: "asset", entityId: asset.id }} />
      ) : null}
      <ActivityTimeline household={household} entity={{ moduleId: "maintenance", entityType: "asset", entityId: asset.id }} />
    </>
  );
}

function History({ household, asset }: { household: HouseholdView; asset: Asset }) {
  const t = useTranslations();
  const memberName = useMemberName(household.id);
  const history = useAssetHistory(household.id, asset.id);
  const entries = (history.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <>
      <div className="flex flex-wrap gap-x-4">
        {mayDo(household, "maintenance.intervention.create") ? (
          <Link to="/h/$householdId/maintenance/interventions/new" params={{ householdId: household.id }} search={{ assetId: asset.id }} className={actionLinkClass}>
            {t("maintenance.work.new")}
          </Link>
        ) : null}
        {mayDo(household, "maintenance.issue.create") && asset.status !== "RETIRED" ? (
          <Link to="/h/$householdId/maintenance/issues/new" params={{ householdId: household.id }} search={{ assetId: asset.id }} className={actionLinkClass} data-testid="asset-issue-new">
            {t("maintenance.issues.new")}
          </Link>
        ) : null}
      </div>
      <PagedList query={history} isEmpty={entries.length === 0} empty={<EmptyState text={t("maintenance.assets.noHistory")} />}>
        <ul className="flex flex-col gap-2">
          {entries.map(({ intervention, issue }) =>
            intervention ? (
              <InterventionRow key={intervention.id} householdId={household.id} intervention={intervention} memberName={memberName} showAsset={false} />
            ) : issue ? (
              <IssueRow key={issue.id} household={household} issue={issue} memberName={memberName} showAsset={false} />
            ) : null,
          )}
        </ul>
      </PagedList>
    </>
  );
}

function Tasks({ household, asset }: { household: HouseholdView; asset: Asset }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const memberName = useMemberName(household.id);
  const run = useTaskActions(household, today);
  return (
    <>
      {mayDo(household, "maintenance.task.create") && asset.status !== "RETIRED" ? (
        <Link to="/h/$householdId/maintenance/tasks/new" params={{ householdId: household.id }} search={{ assetId: asset.id }} className={actionLinkClass} data-testid="asset-task-new">
          {t("maintenance.form.newTask")}
        </Link>
      ) : null}
      {run.feedback}
      {asset.tasks.length === 0 ? (
        <EmptyState text={t("maintenance.assets.noTasks")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {asset.tasks.map((task) => (
            <TaskRow key={task.id} household={household} task={task} today={today} showProperty={false} memberName={memberName} run={run} />
          ))}
        </ul>
      )}
    </>
  );
}

function AssetDetail({ household, registry, asset, tab, onTab, onOpen, onRemoved }: { household: HouseholdView; registry: WebRegistry; asset: Asset; tab: AssetTab; onTab(tab: AssetTab): void; onOpen(assetId: string): void; onRemoved(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const [replacing, setReplacing] = useState(false);
  if (replacing) return <ReplaceAssetForm household={household} asset={asset} onReplaced={onOpen} onCancel={() => setReplacing(false)} />;
  // Cada pestaña, solo si se puede ver lo que enseña.
  const tabs = ASSET_TABS.filter((value) => (value === "history" ? can(household, "maintenance.intervention.read") : value === "documents" ? can(household, "core.document.read") : value !== "tasks" || can(household, "maintenance.task.read")));
  const current = tabs.includes(tab) ? tab : "summary";
  return (
    <>
      <header className="flex flex-col gap-2">
        <h1 className="text-xl font-bold break-words">{asset.name}</h1>
        <p className="flex flex-wrap gap-2">
          {asset.status === "IN_USE" ? null : <Badge data-testid="asset-status">{label("assetStatus", asset.status, MAINTENANCE_ASSET_STATUSES)}</Badge>}
          <WarrantyBadge warranty={asset.warranty} />
        </p>
      </header>
      <AssetActions household={household} asset={asset} onReplace={() => setReplacing(true)} onOpen={onOpen} onRemoved={onRemoved} />
      <fieldset className="flex gap-1 overflow-x-auto">
        <legend className="sr-only">{t("maintenance.assets.tab.label")}</legend>
        {tabs.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={current === value}
            onClick={() => onTab(value)}
            className="min-h-11 shrink-0 rounded-card px-3 text-sm text-muted hover:bg-surface focus-visible:outline-2 focus-visible:outline-primary aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-primary"
            data-testid={`asset-tab-${value}`}
          >
            {t(`maintenance.assets.tab.${value}`)}
          </button>
        ))}
      </fieldset>
      {current === "summary" ? <Summary household={household} asset={asset} /> : null}
      {current === "history" ? <History household={household} asset={asset} /> : null}
      {current === "tasks" ? <Tasks household={household} asset={asset} /> : null}
      {current === "documents" ? <DocumentList household={household} subject={{ moduleId: "maintenance", entityType: "asset", entityId: asset.id }} descriptors={registry.descriptors} /> : null}
    </>
  );
}

/** Ficha de un elemento (`/assets/{assetId}`, RF-MAN-06): Resumen, Historial, Tareas y Documentos. */
export function AssetDetailPage({
  household,
  registry,
  assetId,
  tab,
  onTab,
  onOpen,
  onRemoved,
}: {
  household: HouseholdView;
  registry: WebRegistry;
  assetId: string;
  tab: AssetTab;
  onTab(tab: AssetTab): void;
  onOpen(assetId: string): void;
  onRemoved(): void;
}) {
  const t = useTranslations();
  const asset = useAsset(household.id, assetId);
  return (
    <ChildPage household={household} parent="assets" testId="asset-page">
      <Loaded query={asset} notFound={t("maintenance.assets.missing")}>
        {(data) => <AssetDetail key={data.id} household={household} registry={registry} asset={data} tab={tab} onTab={onTab} onOpen={onOpen} onRemoved={onRemoved} />}
      </Loaded>
    </ChildPage>
  );
}
