import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useArchiveProperty, useProperties, useProperty, useRemoveProperty, useSetDefaultProperty, useUnarchiveProperty } from "@fogarr/module-maintenance/client/use-properties";
import { useTaskTemplates } from "@fogarr/module-maintenance/client/use-tasks";
import { MAINTENANCE_PROPERTY_KINDS, MAINTENANCE_PROPERTY_TENURES, type Property } from "@fogarr/module-maintenance/domain/types";
import { ActivityTimeline, AllocatedCosts, DocumentList } from "@/core/components";
import { can, type HouseholdView, type WebRegistry } from "@/core/household";
import { Button, Card, CheckboxField, ConfirmDialog, Icon, SelectField } from "@/ui";
import { ChildPage, TabbedPage } from "../components/page";
import { PropertyForm } from "../components/property-form";
import { RoomsSection } from "../components/rooms-section";
import { Badge, DataRow, ErrorNote, Loaded, mayDo } from "../components/shared";
import { useEnumLabel } from "../components/task-text";
import { TemplateSuggestions } from "../components/template-suggestions";

/** Las que se ofrecen al crear una segunda residencia (F-06). */
const SEASON_TEMPLATES: readonly string[] = ["seasonOpen", "seasonClose"];

/** Viviendas (`/properties`, RF-MAN-02). */
export function PropertyListPage({ household, onOpen }: { household: HouseholdView; onOpen(propertyId: string): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [saved, setSaved] = useState<Property | null>(null);
  const properties = useProperties(household.id, includeArchived ? { includeArchived: true } : {});
  const canCreate = mayDo(household, "maintenance.property.create");
  const canPlan = mayDo(household, "maintenance.task.create");
  const templates = useTaskTemplates(household.id, {}, { enabled: creating && canPlan });
  const season = (templates.data?.items ?? []).filter((template) => SEASON_TEMPLATES.includes(template.key));
  const action =
    canCreate && !creating ? (
      <Button onClick={() => setCreating(true)} data-testid="property-new">
        <Icon name="Plus" />
        {t("maintenance.properties.add")}
      </Button>
    ) : null;
  return (
    <TabbedPage household={household} title={t("maintenance.tabs.properties")} action={action} testId="properties-page">
      {creating && !saved ? (
        <PropertyForm
          household={household}
          onCancel={() => setCreating(false)}
          onSaved={(property) => {
            if (property.kind === "SECOND_RESIDENCE" && canPlan && season.length > 0) setSaved(property);
            else onOpen(property.id);
          }}
        />
      ) : null}
      {saved ? <TemplateSuggestions household={household} templates={season} target={{ propertyId: saved.id }} onClose={() => onOpen(saved.id)} /> : null}
      <Loaded query={properties}>
        {({ items }) => (
          <ul className="flex flex-col gap-2">
            {items.map((property) => (
              <li key={property.id} className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-property={property.name}>
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <Link to="/h/$householdId/maintenance/properties/$propertyId" params={{ householdId: household.id, propertyId: property.id }} className="break-words hover:underline">
                    {property.name}
                  </Link>
                  {property.isDefault ? <Badge tone="primary">{t("maintenance.properties.default")}</Badge> : null}
                  {property.archivedAt ? <Badge>{t("maintenance.properties.archived")}</Badge> : null}
                </p>
                <p className="text-sm text-muted">
                  {[label("propertyKind", property.kind, MAINTENANCE_PROPERTY_KINDS), property.city, t("maintenance.rooms.assetCount", { count: property.assetCount }), t("maintenance.properties.taskCount", { count: property.activeTaskCount })].filter(Boolean).join(" · ")}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      <CheckboxField label={t("maintenance.properties.showArchived")} checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} />
    </TabbedPage>
  );
}

function PropertyDetail({ household, registry, property, onRemoved }: { household: HouseholdView; registry: WebRegistry; property: Property; onRemoved(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const active = useProperties(household.id);
  const archive = useArchiveProperty();
  const unarchive = useUnarchiveProperty();
  const setDefault = useSetDefaultProperty();
  const remove = useRemoveProperty();
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"archive" | "remove" | null>(null);
  const [newDefault, setNewDefault] = useState("");
  const target = { householdId: household.id, propertyId: property.id };
  const writable = mayDo(household, "maintenance.property.update");
  const archived = property.archivedAt !== null;
  const others = (active.data?.items ?? []).filter((item) => item.id !== property.id);
  // Archivar la de por defecto exige elegir otra (RF-MAN-02 c); la única activa no se archiva.
  const replacement = newDefault || (others[0]?.id ?? "");
  const close = () => {
    setDialog(null);
    archive.reset();
    remove.reset();
  };
  return (
    <>
      <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold break-words">
        {property.name}
        {property.isDefault ? <Badge tone="primary">{t("maintenance.properties.default")}</Badge> : null}
        {archived ? <Badge>{t("maintenance.properties.archived")}</Badge> : null}
      </h1>
      {editing ? (
        <PropertyForm household={household} property={property} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      ) : (
        <Card>
          <dl className="flex flex-col gap-2">
            <DataRow label={t("maintenance.properties.kind")}>{label("propertyKind", property.kind, MAINTENANCE_PROPERTY_KINDS)}</DataRow>
            <DataRow label={t("maintenance.properties.tenure")}>{label("propertyTenure", property.tenure, MAINTENANCE_PROPERTY_TENURES)}</DataRow>
            <DataRow label={t("maintenance.properties.address")}>{[property.addressLine, [property.postalCode, property.city].filter(Boolean).join(" "), property.country].filter(Boolean).join("\n")}</DataRow>
            <DataRow label={t("maintenance.properties.cadastralRef")}>{property.cadastralRef}</DataRow>
            <DataRow label={t("maintenance.properties.builtYear")}>{property.builtYear ? String(property.builtYear) : null}</DataRow>
            <DataRow label={t("maintenance.properties.surface")}>{property.surfaceM2 ? String(property.surfaceM2) : null}</DataRow>
            <DataRow label={t("maintenance.common.notes")}>{property.notes}</DataRow>
          </dl>
        </Card>
      )}
      <div className="flex flex-wrap gap-2">
        {writable && !editing ? (
          <Button variant="secondary" onClick={() => setEditing(true)} data-testid="property-edit">
            {t("maintenance.common.edit")}
          </Button>
        ) : null}
        {writable && !archived && !property.isDefault ? (
          <Button variant="secondary" disabled={setDefault.isPending} onClick={() => setDefault.mutate(target)}>
            {t("maintenance.properties.makeDefault")}
          </Button>
        ) : null}
        {writable && !archived && others.length > 0 ? (
          <Button variant="secondary" onClick={() => setDialog("archive")} data-testid="property-archive">
            {t("maintenance.properties.archive")}
          </Button>
        ) : null}
        {writable && archived ? (
          <Button variant="secondary" disabled={unarchive.isPending} onClick={() => unarchive.mutate(target)}>
            {t("maintenance.properties.unarchive")}
          </Button>
        ) : null}
        {mayDo(household, "maintenance.property.delete") && property.isEmpty && !property.isDefault ? (
          <Button variant="danger" onClick={() => setDialog("remove")}>
            {t("maintenance.common.remove")}
          </Button>
        ) : null}
      </div>
      <ErrorNote error={setDefault.error ?? unarchive.error} />
      <RoomsSection household={household} property={property} />
      {can(household, "maintenance.intervention.readCosts") ? <AllocatedCosts household={household} subject={{ moduleId: "maintenance", entityType: "property", entityId: property.id }} /> : null}
      {can(household, "core.document.read") ? <DocumentList household={household} subject={{ moduleId: "maintenance", entityType: "property", entityId: property.id }} descriptors={registry.descriptors} /> : null}
      <ActivityTimeline household={household} entity={{ moduleId: "maintenance", entityType: "property", entityId: property.id }} />
      <ConfirmDialog
        open={dialog === "archive"}
        title={t("maintenance.properties.archiveTitle", { name: property.name })}
        confirmLabel={t("maintenance.properties.archive")}
        cancelLabel={t("common.cancel")}
        pending={archive.isPending}
        onCancel={close}
        onConfirm={() => archive.mutate({ ...target, ...(property.isDefault ? { newDefaultPropertyId: replacement } : {}) }, { onSuccess: close })}
      >
        <p>{t("maintenance.properties.archiveBody")}</p>
        {property.isDefault ? <SelectField label={t("maintenance.properties.newDefault")} value={replacement} options={others.map((item) => ({ value: item.id, label: item.name }))} onChange={(event) => setNewDefault(event.target.value)} /> : null}
        <ErrorNote error={archive.error} />
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === "remove"}
        title={t("maintenance.properties.removeTitle", { name: property.name })}
        confirmLabel={t("maintenance.common.remove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={close}
        onConfirm={() => remove.mutate(target, { onSuccess: onRemoved })}
      >
        <p>{t("maintenance.properties.removeBody")}</p>
        <ErrorNote error={remove.error} />
      </ConfirmDialog>
    </>
  );
}

/** Ficha de una vivienda (`/properties/{propertyId}`, RF-MAN-03 y 04): datos, estancias, gastos imputados (RF-NUC-174) y documentos. */
export function PropertyDetailPage({ household, registry, propertyId, onRemoved }: { household: HouseholdView; registry: WebRegistry; propertyId: string; onRemoved(): void }) {
  const t = useTranslations();
  const property = useProperty(household.id, propertyId);
  return (
    <ChildPage household={household} parent="properties" testId="property-page">
      <Loaded query={property} notFound={t("maintenance.properties.missing")}>
        {(data) => <PropertyDetail household={household} registry={registry} property={data} onRemoved={onRemoved} />}
      </Loaded>
    </ChildPage>
  );
}
