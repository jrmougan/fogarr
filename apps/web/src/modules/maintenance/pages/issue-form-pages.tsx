import { useTranslations } from "use-intl";
import { useAsset } from "@fogarr/module-maintenance/client/use-assets";
import { useIssue } from "@fogarr/module-maintenance/client/use-issues";
import { useProperties } from "@fogarr/module-maintenance/client/use-properties";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { IssueForm } from "../components/issue-form";
import { ChildPage, ReadOnlyNote } from "../components/page";
import { Loaded, mayDo } from "../components/shared";
import type { PresetSearch } from "./search";

/** Alta de una incidencia (`/issues/new`, RF-MAN-33). */
export function IssueNewPage({ household, preset, onSaved, onCancel }: { household: HouseholdView; preset: PresetSearch; onSaved(issueId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const properties = useProperties(household.id);
  const asset = useAsset(household.id, preset.assetId ?? "", { enabled: preset.assetId !== undefined });
  const waiting = preset.assetId !== undefined && asset.isPending;
  return (
    <ChildPage household={household} parent="issues" title={t("maintenance.issues.new")} testId="issue-new-page">
      {!mayDo(household, "maintenance.issue.create") ? (
        <Card>
          <ReadOnlyNote />
        </Card>
      ) : waiting ? (
        <p className="text-sm text-muted">{t("common.loading")}</p>
      ) : (
        <Loaded query={properties}>
          {({ items }) => {
            const start = items.find((property) => property.id === (asset.data?.propertyId ?? preset.propertyId)) ?? items.find((property) => property.isDefault) ?? items[0];
            return <IssueForm household={household} properties={items} preset={{ propertyId: asset.data?.propertyId ?? start?.id, assetId: asset.data?.id }} onSaved={onSaved} onCancel={onCancel} />;
          }}
        </Loaded>
      )}
    </ChildPage>
  );
}

/** Edición de una incidencia (`/issues/{issueId}/edit`): cualquiera con permiso, o quien la abrió mientras siga pendiente. */
export function IssueEditPage({ household, issueId, onDone }: { household: HouseholdView; issueId: string; onDone(): void }) {
  const t = useTranslations();
  const issue = useIssue(household.id, issueId);
  // Con las archivadas: la incidencia puede ser de una de ellas.
  const properties = useProperties(household.id, { includeArchived: true });
  return (
    <ChildPage household={household} parent="issues" title={t("maintenance.issues.edit")} testId="issue-edit-page">
      <Loaded query={issue} notFound={t("maintenance.issues.missing")}>
        {(data) =>
          data.canUpdate && household.status !== "ARCHIVED" ? (
            <Loaded query={properties}>
              {(list) => <IssueForm household={household} issue={data} properties={list.items.filter((property) => property.archivedAt === null || property.id === data.propertyId)} onSaved={onDone} onCancel={onDone} />}
            </Loaded>
          ) : (
            <Card>
              <ReadOnlyNote />
            </Card>
          )
        }
      </Loaded>
    </ChildPage>
  );
}
