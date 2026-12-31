import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon, keepActiveInView } from "@/ui";
import { mayDo } from "./shared";

const tabClass =
  "flex min-h-11 items-center rounded-card px-3 text-sm whitespace-nowrap text-muted hover:bg-surface hover:text-text data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-primary";

/** Navegación entre las pantallas de Mantenimiento, según los permisos (solo oculta enlaces). */
export function MaintenanceTabs({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const params = { householdId: household.id };
  return (
    <nav ref={keepActiveInView} aria-label={t("maintenance.module.name")} className="flex gap-1 overflow-x-auto" data-testid="maintenance-tabs">
      <Link to="/h/$householdId/maintenance" params={params} activeOptions={{ exact: true, includeSearch: false }} className={tabClass}>
        {t("maintenance.tabs.home")}
      </Link>
      <Link to="/h/$householdId/maintenance/tasks" params={params} activeOptions={{ includeSearch: false }} className={tabClass}>
        {t("maintenance.nav.tasks")}
      </Link>
      <Link to="/h/$householdId/maintenance/chores" params={params} className={tabClass}>
        {t("maintenance.nav.chores")}
      </Link>
      {can(household, "maintenance.asset.read") ? (
        <Link to="/h/$householdId/maintenance/assets" params={params} activeOptions={{ includeSearch: false }} className={tabClass}>
          {t("maintenance.nav.assets")}
        </Link>
      ) : null}
      {can(household, "maintenance.issue.read") ? (
        <Link to="/h/$householdId/maintenance/issues" params={params} activeOptions={{ includeSearch: false }} className={tabClass}>
          {t("maintenance.nav.issues")}
        </Link>
      ) : null}
      {can(household, "maintenance.contract.read") ? (
        <Link to="/h/$householdId/maintenance/contracts" params={params} activeOptions={{ includeSearch: false }} className={tabClass}>
          {t("maintenance.nav.contracts")}
        </Link>
      ) : null}
      {can(household, "maintenance.intervention.read") ? (
        <Link to="/h/$householdId/maintenance/history" params={params} activeOptions={{ includeSearch: false }} className={tabClass}>
          {t("maintenance.tabs.history")}
        </Link>
      ) : null}
      {can(household, "maintenance.intervention.readCosts") ? (
        <Link to="/h/$householdId/maintenance/reports" params={params} activeOptions={{ includeSearch: false }} className={tabClass}>
          {t("maintenance.tabs.reports")}
        </Link>
      ) : null}
      {can(household, "maintenance.property.read") ? (
        <Link to="/h/$householdId/maintenance/properties" params={params} className={tabClass}>
          {t("maintenance.tabs.properties")}
        </Link>
      ) : null}
      <Link to="/h/$householdId/maintenance/templates" params={params} className={tabClass}>
        {t("maintenance.tabs.templates")}
      </Link>
      {can(household, "core.contact.read") ? (
        <Link to="/h/$householdId/contacts" params={params} className={tabClass}>
          {t("maintenance.tabs.contacts")}
        </Link>
      ) : null}
      {can(household, "core.document.read") ? (
        <Link to="/h/$householdId/documents" params={params} search={{ module: "maintenance" }} className={tabClass}>
          {t("maintenance.tabs.documents")}
        </Link>
      ) : null}
      {can(household, "maintenance.property.update") ? (
        <Link to="/h/$householdId/maintenance/settings" params={params} className={tabClass}>
          {t("maintenance.tabs.settings")}
        </Link>
      ) : null}
    </nav>
  );
}

/** Menú «Añadir» (apartado 6.1), con lo que permite el rol. */
export function AddMenu({ household, propertyId }: { household: HouseholdView; propertyId?: string | undefined }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const params = { householdId: household.id };
  const search = propertyId ? { propertyId } : {};
  const issue = mayDo(household, "maintenance.issue.create");
  const contract = mayDo(household, "maintenance.contract.create");
  const task = mayDo(household, "maintenance.task.create");
  const asset = mayDo(household, "maintenance.asset.create");
  const work = mayDo(household, "maintenance.intervention.create");
  const chore = mayDo(household, "maintenance.chore.manage");
  if (!issue && !task && !chore && !asset && !work && !contract) return null;
  const itemClass = "flex min-h-11 items-center gap-2 rounded-card px-3 text-sm hover:bg-background focus-visible:outline-2 focus-visible:outline-primary";
  return (
    <div className="flex flex-col items-end gap-2">
      <Button onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-controls={listId} data-testid="maintenance-add">
        <Icon name="Plus" />
        {t("maintenance.add.label")}
      </Button>
      <ul id={listId} hidden={!open} className="rounded-card border border-border bg-surface p-1" data-testid="maintenance-add-menu">
        {issue ? (
          <li>
            <Link to="/h/$householdId/maintenance/issues/new" params={params} search={search} className={itemClass}>
              <Icon name="TriangleAlert" />
              {t("maintenance.add.issue")}
            </Link>
          </li>
        ) : null}
        {task ? (
          <li>
            <Link to="/h/$householdId/maintenance/tasks/new" params={params} search={search} className={itemClass}>
              <Icon name="Wrench" />
              {t("maintenance.add.task")}
            </Link>
          </li>
        ) : null}
        {chore ? (
          <li>
            <Link to="/h/$householdId/maintenance/chores/new" params={params} className={itemClass}>
              <Icon name="ListChecks" />
              {t("maintenance.add.chore")}
            </Link>
          </li>
        ) : null}
        {asset ? (
          <li>
            <Link to="/h/$householdId/maintenance/assets/new" params={params} search={search} className={itemClass}>
              <Icon name="Package" />
              {t("maintenance.add.asset")}
            </Link>
          </li>
        ) : null}
        {work ? (
          <li>
            <Link to="/h/$householdId/maintenance/interventions/new" params={params} search={search} className={itemClass}>
              <Icon name="Check" />
              {t("maintenance.add.intervention")}
            </Link>
          </li>
        ) : null}
        {contract ? (
          <li>
            <Link to="/h/$householdId/maintenance/contracts/new" params={params} search={search} className={itemClass}>
              <Icon name="FileText" />
              {t("maintenance.add.contract")}
            </Link>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
