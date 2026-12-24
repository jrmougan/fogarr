import type { ComponentType } from "react";
import { arrangeWidgets, type DashboardWidgetDef, type OwnerId } from "@fogarr/core/kernel";
import { can, type HouseholdView } from "./household";
import { webWidgetIds, type WebRegistry, type WidgetProps } from "./module";

export type WidgetLoader = () => Promise<ComponentType<WidgetProps>>;

/** Widget del núcleo: la misma declaración que la de un módulo, con su componente. */
export interface CoreWidget extends DashboardWidgetDef {
  load: WidgetLoader;
  /** Condición propia, además del permiso: si no se cumple, no hay ni hueco. Sin ella, siempre. */
  visible?: (household: HouseholdView) => boolean;
}

/** Widget que el panel va a pintar: declaración, propietario y componente (carga perezosa). */
export interface DashboardWidget {
  id: string;
  owner: OwnerId;
  order: number;
  size: DashboardWidgetDef["size"];
  titleKey: string;
  load: WidgetLoader;
}

/** Clave i18n del título de un widget: "vehicles.upcoming" → "vehicles.widget.upcoming". */
export function widgetTitleKey(ownerId: string, widgetId: string): string {
  return `${ownerId}.widget.${widgetId.slice(ownerId.length + 1)}`;
}

const forWeb = (widget: DashboardWidgetDef) => !widget.clients || widget.clients.includes("web");

/**
 * Widgets del panel de un hogar (RF-NUC-64 c y d): los que declaran los descriptores de
 * los módulos ACTIVOS más los del núcleo, solo los que son para la web y cuyo permiso
 * tiene el miembro, ordenados por `order` (a igualdad, en el orden del registro). Es el panel
 * original, antes de lo que haya elegido el miembro (`personalDashboard`).
 */
export function dashboardWidgets(household: HouseholdView, registry: WebRegistry, core: readonly CoreWidget[]): DashboardWidget[] {
  const fromModules = registry.manifests
    .filter((manifest) => household.modules.includes(manifest.descriptor.id))
    .flatMap((manifest) => {
      const owner = manifest.descriptor.id;
      const declared = new Set(webWidgetIds(manifest.descriptor));
      return (manifest.descriptor.dashboard ?? []).flatMap((widget): DashboardWidget[] => {
        const load = manifest.widgets[widget.id];
        if (!load || !declared.has(widget.id) || !can(household, widget.permission)) return [];
        return [{ id: widget.id, owner, order: widget.order, size: widget.size, titleKey: widgetTitleKey(owner, widget.id), load }];
      });
    });
  const fromCore = core
    .filter((widget) => forWeb(widget) && can(household, widget.permission) && (widget.visible?.(household) ?? true))
    .map((widget): DashboardWidget => ({ id: widget.id, owner: "core", order: widget.order, size: widget.size, titleKey: widgetTitleKey("core", widget.id), load: widget.load }));
  return [...fromModules, ...fromCore].sort((a, b) => a.order - b.order);
}

/**
 * Los mismos widgets, en el orden que ha elegido el miembro y diciendo cuáles ha ocultado (RF-NUC-65).
 * Lo guardado solo ordena y oculta: nunca añade uno que `dashboardWidgets` no dé.
 */
export function personalDashboard(household: HouseholdView, registry: WebRegistry, core: readonly CoreWidget[]): Array<DashboardWidget & { hidden: boolean }> {
  return arrangeWidgets(dashboardWidgets(household, registry, core), household.preferences?.dashboard ?? null);
}
