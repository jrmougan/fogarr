import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { AttachmentImage } from "@/core/components";
import { useAssets } from "@fogarr/module-maintenance/client/use-assets";
import { assetCategory } from "@fogarr/module-maintenance/domain/catalogs";
import { MAINTENANCE_ASSET_STATUSES, type AssetSummary } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Icon, SelectField, TextField } from "@/ui";
import { useCategoryLabels } from "../components/asset-form";
import { TabbedPage } from "../components/page";
import { PropertySelector, usePropertyScope } from "../components/property-scope";
import { compact, type AssetSearch } from "./search";
import { Badge, EmptyState, mayDo, PagedList, useFormat } from "../components/shared";
import { useEnumLabel } from "../components/task-text";
import { WarrantyBadge } from "../components/warranty-badge";

/** Grupos seguidos por estancia o categoría: el servidor ya los ordena (`sort`), también entre páginas. */
export function groupAssets(assets: readonly AssetSummary[], by: "room" | "category" | undefined): Array<{ key: string; label: string | null; items: AssetSummary[] }> {
  if (!by) return assets.length > 0 ? [{ key: "all", label: null, items: [...assets] }] : [];
  const groups = new Map<string, { key: string; label: string | null; items: AssetSummary[] }>();
  for (const asset of assets) {
    const key = by === "room" ? (asset.roomId ?? "none") : asset.categoryKey;
    const group = groups.get(key) ?? { key, label: by === "room" ? asset.roomName : asset.categoryName, items: [] };
    group.items.push(asset);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function AssetRow({ household, asset, showProperty }: { household: HouseholdView; asset: AssetSummary; showProperty: boolean }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { date } = useFormat();
  const facts = [asset.categoryName, [asset.brand, asset.model].filter(Boolean).join(" "), asset.roomName, showProperty ? asset.propertyName : null].filter(Boolean).join(" · ");
  return (
    <li className="flex items-center gap-3 rounded-card border border-border bg-surface p-3" data-asset={asset.name} data-testid="asset-item">
      <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-card bg-background text-muted">
        {asset.photoAttachmentId ? <AttachmentImage householdId={household.id} attachmentId={asset.photoAttachmentId} alt="" className="size-12 object-cover" /> : <Icon name={assetCategory(asset.categoryKey).icon} />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Link to="/h/$householdId/maintenance/assets/$assetId" params={{ householdId: household.id, assetId: asset.id }} className="font-medium break-words hover:underline">
          {asset.name}
        </Link>
        <p className="text-sm break-words text-muted">{facts}</p>
        <p className="flex flex-wrap gap-2 text-sm">
          {asset.status === "IN_USE" ? null : <Badge>{label("assetStatus", asset.status, MAINTENANCE_ASSET_STATUSES)}</Badge>}
          <WarrantyBadge warranty={asset.warranty} />
          {asset.nextTask ? (
            <span className={asset.nextTask.overdue ? "text-danger" : "text-muted"}>
              {t(asset.nextTask.overdue ? "maintenance.assets.nextTaskOverdue" : "maintenance.assets.nextTask", { title: asset.nextTask.title, date: date(asset.nextTask.dueDate) })}
            </span>
          ) : null}
        </p>
      </div>
    </li>
  );
}

/** Inventario (`/assets`, RF-MAN-08 y 09): búsqueda, filtros y agrupación por estancia o categoría. */
export function AssetListPage({ household, search, onSearch }: { household: HouseholdView; search: AssetSearch; onSearch(next: AssetSearch): void }) {
  const t = useTranslations();
  const categories = useCategoryLabels();
  const set = (patch: { [K in keyof AssetSearch]?: AssetSearch[K] | undefined | "" }) => onSearch(compact({ ...search, ...patch }) as AssetSearch);
  const scope = usePropertyScope(household, search.propertyId, (propertyId) => set({ propertyId, roomId: undefined }));
  const [query, setQuery] = useState(search.q ?? "");
  const q = query.trim();

  // La búsqueda llega a la URL (y al servidor) al dejar de escribir.
  useEffect(() => {
    if (q === (search.q ?? "")) return undefined;
    const timer = window.setTimeout(() => set({ q }), 250);
    return () => window.clearTimeout(timer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const list = useAssets(household.id, {
    ...(scope.propertyId ? { propertyId: scope.propertyId } : {}),
    ...(search.roomId ? { roomId: search.roomId } : {}),
    ...(search.categoryKey ? { categoryKey: search.categoryKey } : {}),
    ...(search.status ? { status: search.status } : {}),
    ...(search.q ? { q: search.q } : {}),
    ...(search.group ? { sort: search.group } : {}),
  });
  const assets = (list.data?.pages ?? []).flatMap((page) => page.items);
  const filtered = Boolean(search.q || search.roomId || search.categoryKey || search.status);
  const rooms = scope.properties.filter((property) => !scope.propertyId || property.id === scope.propertyId).flatMap((property) => property.rooms.map((room) => ({ value: room.id, label: scope.several && !scope.propertyId ? `${room.name} · ${property.name}` : room.name })));
  const add = mayDo(household, "maintenance.asset.create") ? (
    <Button asChild>
      <Link to="/h/$householdId/maintenance/assets/new" params={{ householdId: household.id }} search={scope.propertyId ? { propertyId: scope.propertyId } : {}} data-testid="asset-new">
        <Icon name="Plus" />
        {t("maintenance.assets.new")}
      </Link>
    </Button>
  ) : null;

  return (
    <TabbedPage household={household} title={t("maintenance.nav.assets")} action={add} testId="assets-page">
      <PropertySelector scope={scope} />
      <TextField label={t("maintenance.assets.search")} type="search" value={query} maxLength={100} onChange={(event) => setQuery(event.target.value)} data-testid="assets-search" />
      <details className="rounded-card border border-border px-3" open={Boolean(search.roomId || search.categoryKey || search.status || search.group) || undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm">{t("maintenance.common.filters")}</summary>
        <div className="grid gap-3 pb-3 sm:grid-cols-2">
          <SelectField
            label={t("maintenance.assets.groupBy")}
            value={search.group ?? ""}
            options={[
              { value: "", label: t("maintenance.assets.groupNone") },
              { value: "room", label: t("maintenance.common.room") },
              { value: "category", label: t("maintenance.assets.category") },
            ]}
            onChange={(event) => set({ group: event.target.value === "room" || event.target.value === "category" ? event.target.value : undefined })}
          />
          <SelectField
            label={t("maintenance.assets.status")}
            value={search.status ?? ""}
            options={[{ value: "", label: t("maintenance.assets.notRetired") }, ...MAINTENANCE_ASSET_STATUSES.map((value) => ({ value, label: t(`maintenance.assetStatus.${value}`) }))]}
            onChange={(event) => set({ status: MAINTENANCE_ASSET_STATUSES.find((value) => value === event.target.value) })}
          />
          <SelectField label={t("maintenance.common.room")} value={search.roomId ?? ""} options={[{ value: "", label: t("maintenance.common.allRooms") }, ...rooms]} onChange={(event) => set({ roomId: event.target.value })} />
          <SelectField
            label={t("maintenance.assets.category")}
            value={search.categoryKey ?? ""}
            options={[{ value: "", label: t("maintenance.assets.allCategories") }, ...categories.map(({ key, label }) => ({ value: key, label }))]}
            onChange={(event) => set({ categoryKey: event.target.value })}
          />
        </div>
      </details>
      <PagedList query={list} isEmpty={assets.length === 0} empty={<EmptyState text={t(filtered ? "maintenance.assets.noMatch" : "maintenance.assets.empty")} testId="assets-empty" />}>
        {groupAssets(assets, search.group).map((group) => (
          <section key={group.key} className="flex flex-col gap-2" data-testid="asset-group">
            {search.group ? <h2 className="text-base font-semibold">{group.label ?? t("maintenance.common.noRoom")}</h2> : null}
            <ul className="flex flex-col gap-2">
              {group.items.map((asset) => (
                <AssetRow key={asset.id} household={household} asset={asset} showProperty={scope.several} />
              ))}
            </ul>
          </section>
        ))}
      </PagedList>
    </TabbedPage>
  );
}
