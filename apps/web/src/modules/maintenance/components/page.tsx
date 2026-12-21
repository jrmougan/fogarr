import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { HouseholdView } from "@/core/household";
import { MaintenanceTabs } from "./maintenance-tabs";
import { backClass } from "./shared";

/** Pantalla de listado: título, acción y las pestañas del módulo. */
export function TabbedPage({ household, title, action, testId, children }: { household: HouseholdView; title: string; action?: ReactNode; testId: string; children: ReactNode }) {
  return (
    <div className="flex max-w-3xl flex-col gap-4" data-testid={testId}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <h1 className="text-xl font-bold">{title}</h1>
        {action}
      </header>
      <MaintenanceTabs household={household} />
      {children}
    </div>
  );
}

const PARENTS = {
  home: { to: "/h/$householdId/maintenance", label: "maintenance.nav.home" },
  tasks: { to: "/h/$householdId/maintenance/tasks", label: "maintenance.nav.tasks" },
  chores: { to: "/h/$householdId/maintenance/chores", label: "maintenance.nav.chores" },
  assets: { to: "/h/$householdId/maintenance/assets", label: "maintenance.nav.assets" },
  issues: { to: "/h/$householdId/maintenance/issues", label: "maintenance.nav.issues" },
  contracts: { to: "/h/$householdId/maintenance/contracts", label: "maintenance.nav.contracts" },
  history: { to: "/h/$householdId/maintenance/history", label: "maintenance.tabs.history" },
  properties: { to: "/h/$householdId/maintenance/properties", label: "maintenance.tabs.properties" },
} as const;

/** Pantalla de una ficha o de un formulario: vuelve a su listado. */
export function ChildPage({ household, parent, title, testId, children }: { household: HouseholdView; parent: keyof typeof PARENTS; title?: string; testId: string; children: ReactNode }) {
  const t = useTranslations();
  const { to, label } = PARENTS[parent];
  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid={testId}>
      <Link to={to} params={{ householdId: household.id }} className={backClass}>
        ← {t(label)}
      </Link>
      {title ? <h1 className="text-xl font-bold">{title}</h1> : null}
      {children}
    </div>
  );
}

/** Pantalla que no se puede usar: hogar archivado o sin permiso para escribir. */
export function ReadOnlyNote() {
  const t = useTranslations();
  return <p className="text-sm text-muted">{t("maintenance.common.readOnly")}</p>;
}
