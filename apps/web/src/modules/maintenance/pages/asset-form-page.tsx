import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useAsset, useCreateAsset, useUpdateAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useMaintenanceSettings } from "@fogarr/module-maintenance/client/use-overview";
import { useProperties } from "@fogarr/module-maintenance/client/use-properties";
import type { Asset, Property } from "@fogarr/module-maintenance/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { assetToDraft, assetUpdateInput, newAssetDraft } from "../components/asset-draft";
import { AssetForm } from "../components/asset-form";
import { ChildPage, ReadOnlyNote } from "../components/page";
import type { PropertySearch } from "./search";
import { Loaded, mayDo, useFormat } from "../components/shared";
import { TemplateSuggestions, useAssetSuggestions } from "../components/template-suggestions";

function NewAsset({ household, properties, preset, onSaved, onCancel }: { household: HouseholdView; properties: readonly Property[]; preset: PropertySearch; onSaved(assetId: string): void; onCancel(): void }) {
  const create = useCreateAsset();
  const [saved, setSaved] = useState<Asset | null>(null);
  const suggestions = useAssetSuggestions(household, saved?.categoryKey);
  const nothingToSuggest = saved !== null && suggestions.ready && suggestions.templates.length === 0;
  const start = properties.find((property) => property.id === preset.propertyId) ?? properties.find((property) => property.isDefault) ?? properties[0];
  const [initial] = useState(() => newAssetDraft({ propertyId: start?.id }));

  useEffect(() => {
    if (saved && nothingToSuggest) onSaved(saved.id);
    // Solo al saberse que no hay plantillas que ofrecer.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, nothingToSuggest]);

  return (
    <>
      <AssetForm
        household={household}
        properties={properties}
        initial={initial}
        // Ya guardado, volver a enviar crearía otro igual mientras se contesta a las sugerencias.
        pending={create.isPending || saved !== null}
        error={create.error}
        onCancel={onCancel}
        onSubmit={({ create: input }) => create.mutate({ householdId: household.id, ...input }, { onSuccess: setSaved })}
      />
      {saved && suggestions.templates.length > 0 ? (
        <TemplateSuggestions household={household} templates={suggestions.templates} target={{ propertyId: saved.propertyId, assetId: saved.id }} onClose={() => onSaved(saved.id)} />
      ) : null}
    </>
  );
}

/** Alta de un elemento (`/assets/new`, RF-MAN-05, F-01). */
export function AssetNewPage({ household, preset, onSaved, onCancel }: { household: HouseholdView; preset: PropertySearch; onSaved(assetId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const properties = useProperties(household.id);
  // Se piden ya: la garantía legal propuesta depende de ellos.
  useMaintenanceSettings(household.id);
  return (
    <ChildPage household={household} parent="assets" title={t("maintenance.assets.new")} testId="asset-new-page">
      {mayDo(household, "maintenance.asset.create") ? (
        <Loaded query={properties}>{(data) => <NewAsset household={household} properties={data.items} preset={preset} onSaved={onSaved} onCancel={onCancel} />}</Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </ChildPage>
  );
}

function EditAsset({ household, asset, properties, onDone }: { household: HouseholdView; asset: Asset; properties: readonly Property[]; onDone(): void }) {
  const { decimal } = useFormat();
  const update = useUpdateAsset();
  // Se envía la diferencia con lo que esta persona vio al abrir.
  const [initial] = useState(() => assetToDraft(asset, decimal));
  return (
    <AssetForm
      household={household}
      properties={properties}
      initial={initial}
      editing
      pending={update.isPending}
      error={update.error}
      onCancel={onDone}
      onSubmit={({ draft }) => {
        const changes = assetUpdateInput(draft, initial, can(household, "maintenance.intervention.readCosts"));
        if (Object.keys(changes).length === 0) onDone();
        else update.mutate({ householdId: household.id, assetId: asset.id, ...changes }, { onSuccess: onDone });
      }}
    />
  );
}

/** Edición de un elemento (`/assets/{assetId}/edit`); cambiar la vivienda lo mueve con sus tareas. */
export function AssetEditPage({ household, assetId, onDone }: { household: HouseholdView; assetId: string; onDone(): void }) {
  const t = useTranslations();
  const asset = useAsset(household.id, assetId);
  const properties = useProperties(household.id, { includeArchived: true });
  return (
    <ChildPage household={household} parent="assets" title={t("maintenance.assets.edit")} testId="asset-edit-page">
      {mayDo(household, "maintenance.asset.update") ? (
        <Loaded query={asset} notFound={t("maintenance.assets.missing")}>
          {(data) => (
            <Loaded query={properties}>
              {(list) => <EditAsset household={household} asset={data} properties={list.items.filter((property) => property.archivedAt === null || property.id === data.propertyId)} onDone={onDone} />}
            </Loaded>
          )}
        </Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </ChildPage>
  );
}
