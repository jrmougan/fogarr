import { Link, useLocation } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useServerMeta } from "@fogarr/core/client";
import { quickActionsFor, type ModuleDescriptor } from "@fogarr/core/kernel";
import { QUICK_ACTION_ROUTES, repeatQuickAction, type HouseholdView, type QuickActionTarget } from "@/core/household";
import { Icon } from "@/ui";
import { MoreSheet } from "./more-sheet";

export interface QuickAction {
  /** `id` de la acción en el descriptor, p. ej. "vehicles.newRefuel". */
  id: string;
  labelKey: string;
  icon: string;
  target: QuickActionTarget;
}

/**
 * Lo que ofrece el botón «+» a este miembro (RF-NUC-66), por orden; vacío, no hay botón. Mientras
 * no se sepa qué ofrece la instancia, lo que depende de ella no sale.
 */
export function useQuickActions(household: HouseholdView, descriptors: readonly ModuleDescriptor[]): QuickAction[] {
  const meta = useServerMeta();
  const { modules, permissions, status } = household;
  return quickActionsFor(descriptors, "web", { modules, permissions, status, features: { ocr: meta.data?.features.ocr ?? false } }).flatMap(({ id, labelKey, icon }) => {
    const target = QUICK_ACTION_ROUTES[id];
    return target ? [{ id, labelKey, icon, target }] : [];
  });
}

/** Hoja con las acciones rápidas; se cierra al elegir una. La de la pantalla ya abierta la atiende esa pantalla. */
export function QuickActionsSheet({ householdId, actions, open, onClose, linkClass }: { householdId: string; actions: readonly QuickAction[]; open: boolean; onClose(): void; linkClass: string }) {
  const t = useTranslations();
  const pathname = useLocation({ select: (location) => location.pathname });

  function choose({ id, target }: QuickAction): void {
    onClose();
    if (target.to.replace("$householdId", householdId) === pathname) repeatQuickAction(id);
  }

  return (
    <MoreSheet open={open} onClose={onClose} title={t("core.nav.quickActionsTitle")} testId="quick-actions-sheet">
      <ul className="flex flex-col gap-1">
        {actions.map((action) => (
          <li key={action.id}>
            <Link to={action.target.to} params={{ householdId }} search={action.target.search ?? {}} className={linkClass} onClick={() => choose(action)} data-action={action.id}>
              <Icon name={action.icon} />
              {t(action.labelKey)}
            </Link>
          </li>
        ))}
      </ul>
    </MoreSheet>
  );
}
