import { useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useSetMemberPreferences } from "@fogarr/core/client";
import type { MemberPreferencesInput } from "@fogarr/core/contract";
import { arrangeWidgets, barModules, MAX_BAR_MODULES, mergeArrangement, type DashboardArrangement } from "@fogarr/core/kernel";
import { failureText } from "@/core/api";
import { dashboardWidgets, moduleNavigation, visibleNavigation, type CoreWidget, type HouseholdView, type WebRegistry } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon, SelectField, Switch } from "@/ui";
import { CORE_WIDGETS } from "./core-widgets";

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

/** Lo que se ve de una colocación: el orden y lo oculto, listo para comparar o guardar. */
function arrangementOf(widgets: ReadonlyArray<{ id: string; hidden: boolean }>): { order: string[]; hidden: string[] } {
  return { order: widgets.map((widget) => widget.id), hidden: widgets.filter((widget) => widget.hidden).map((widget) => widget.id) };
}

const moveClass =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-card text-text hover:bg-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-disabled:opacity-30";

/**
 * Personalizar el panel (RF-NUC-65): qué widgets se ven y en qué orden, y qué módulos van en la barra
 * inferior. Es una preferencia personal: vale también con el hogar archivado y no afecta a los demás.
 *
 * Lo que se está cambiando es un borrador; sin él, manda lo guardado. Se guarda solo lo que cambia.
 */
export function CustomizePage({
  household,
  registry,
  coreWidgets = CORE_WIDGETS,
}: {
  household: HouseholdView;
  registry: WebRegistry;
  /** Solo para pruebas: por defecto, los widgets del núcleo. */
  coreWidgets?: readonly CoreWidget[];
}) {
  const t = useTranslations();
  const router = useRouter();
  const save = useSetMemberPreferences();
  const widgetsId = useId();
  const barId = useId();
  const list = useRef<HTMLOListElement>(null);
  const [dashboardDraft, setDashboardDraft] = useState<DashboardArrangement | null>(null);
  const [barDraft, setBarDraft] = useState<readonly string[] | null>(null);
  const [moved, setMoved] = useState<{ id: string; position: number } | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const savedDashboard = household.preferences?.dashboard ?? null;
  const savedBar = household.preferences?.bar ?? null;
  const available = dashboardWidgets(household, registry, coreWidgets);
  const widgets = arrangeWidgets(available, dashboardDraft ?? savedDashboard);
  const primary = visibleNavigation(household, moduleNavigation(registry.descriptors)).filter((item) => item.placement === "primary");
  const modules = primary.map((item) => item.moduleId);
  const bar = barModules(modules, barDraft ?? savedBar);
  const movedWidget = widgets.find((widget) => widget.id === moved?.id);

  // Lo movido no se pierde de vista al bajarlo muchas veces seguidas.
  useEffect(() => {
    if (!moved) return;
    list.current?.querySelector(`[data-customize-widget="${moved.id}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [moved]);

  function edit(next: DashboardArrangement): void {
    setDashboardDraft(next);
    setSaved(false);
  }

  function move(index: number, offset: -1 | 1): void {
    const { order, hidden } = arrangementOf(widgets);
    const target = index + offset;
    const id = order[index];
    const other = order[target];
    // En un extremo el botón sigue ahí (`aria-disabled`), para no perder el foco, pero no hace nada.
    if (id === undefined || other === undefined) return;
    order[target] = id;
    order[index] = other;
    edit({ order, hidden });
    setMoved({ id, position: target + 1 });
  }

  function toggle(id: string, show: boolean): void {
    const { order, hidden } = arrangementOf(widgets);
    edit({ order, hidden: show ? hidden.filter((item) => item !== id) : [...hidden, id] });
    setMoved(null);
  }

  /** Pone un módulo en un hueco; si ya estaba en otro, los dos se intercambian. */
  function choose(slot: number, moduleId: string): void {
    const previous = bar[slot];
    setBarDraft(bar.map((id, index) => (index === slot ? moduleId : id === moduleId && previous !== undefined ? previous : id)));
    setSaved(false);
  }

  async function send(input: MemberPreferencesInput): Promise<void> {
    if (saving) return;
    setSaving(true);
    setSaved(false);
    setMoved(null);
    try {
      if (Object.keys(input).length > 0) {
        await save.mutateAsync({ householdId: household.id, memberId: household.member.id, ...input });
        // El panel y la barra salen del hogar de la guarda de la ruta: se relee.
        await router.invalidate();
      } else {
        save.reset();
      }
      // Lo que se haya cambiado mientras se guardaba sigue siendo un borrador.
      setDashboardDraft((current) => (current === dashboardDraft ? null : current));
      setBarDraft((current) => (current === barDraft ? null : current));
      setSaved(true);
    } catch {
      // Lo explica `save.error`; el borrador se conserva para reintentar.
    } finally {
      setSaving(false);
      setConfirmReset(false);
    }
  }

  function changes(): MemberPreferencesInput {
    const next = arrangementOf(widgets);
    const before = arrangementOf(arrangeWidgets(available, savedDashboard));
    const dashboardChanged = !sameList(next.order, before.order) || !sameList(next.hidden, before.hidden);
    const barChanged = !sameList(bar, barModules(modules, savedBar));
    // Con huecos libres, lo elegido que ahora no se ve conserva el suyo.
    const unseen = (savedBar ?? []).filter((id) => !modules.some((module) => module === id));
    return {
      ...(dashboardChanged ? { dashboard: mergeArrangement(savedDashboard, next) } : {}),
      ...(barChanged ? { bar: [...bar, ...unseen].slice(0, MAX_BAR_MODULES) } : {}),
    };
  }

  const announcement = movedWidget && moved ? t("core.dashboard.moved", { name: t(movedWidget.titleKey), position: moved.position, total: widgets.length }) : "";
  const showSaved = saved && dashboardDraft === null && barDraft === null;

  return (
    <div className="flex flex-col gap-4" data-testid="customize">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-bold">{t("core.dashboard.customizeTitle")}</h1>
        <p className="text-sm text-muted">{t("core.dashboard.customizeIntro")}</p>
      </div>
      {widgets.length > 0 ? (
        <Card title={t("core.dashboard.widgets")}>
          <p id={widgetsId} className="text-sm text-muted">
            {t("core.dashboard.widgetsHint")}
          </p>
          <ol ref={list} aria-label={t("core.dashboard.widgets")} aria-describedby={widgetsId} className="flex flex-col gap-2">
            {widgets.map((widget, index) => {
              const name = t(widget.titleKey);
              return (
                <li key={widget.id} data-customize-widget={widget.id} className="flex scroll-mt-4 scroll-mb-24 items-center gap-1 rounded-card border border-border p-1">
                  <Switch label={t("core.dashboard.show", { name })} checked={!widget.hidden} onChange={(event) => toggle(widget.id, event.target.checked)} />
                  <span className={widget.hidden ? "min-w-0 flex-1 text-sm break-words text-muted" : "min-w-0 flex-1 text-sm font-medium break-words"}>{name}</span>
                  {/* React devuelve el foco al botón pulsado cuando su fila cambia de sitio. */}
                  <button type="button" className={moveClass} aria-label={t("core.dashboard.moveUp", { name })} aria-disabled={index === 0} onClick={() => move(index, -1)}>
                    <Icon name="ArrowUp" />
                  </button>
                  <button type="button" className={moveClass} aria-label={t("core.dashboard.moveDown", { name })} aria-disabled={index === widgets.length - 1} onClick={() => move(index, 1)}>
                    <Icon name="ArrowDown" />
                  </button>
                </li>
              );
            })}
          </ol>
          {/* `<output>`: región viva; siempre montada, para que se anuncie al cambiar. */}
          <output className="sr-only" data-testid="customize-moved">
            {announcement}
          </output>
        </Card>
      ) : null}
      {bar.length > 0 ? (
        <Card title={t("core.dashboard.bar")}>
          <p id={barId} className="text-sm text-muted">
            {t("core.dashboard.barHint")}
          </p>
          <fieldset aria-label={t("core.dashboard.bar")} aria-describedby={barId} className="grid min-w-0 gap-3 sm:grid-cols-3">
            {bar.map((moduleId, slot) => (
              <SelectField
                // El hueco es la posición: al intercambiar módulos, cada desplegable sigue en su sitio.
                key={slot}
                label={t("core.dashboard.barSlot", { position: slot + 1 })}
                value={moduleId}
                options={primary.map((item) => ({ value: item.moduleId, label: t(item.labelKey) }))}
                onChange={(event) => choose(slot, event.target.value)}
              />
            ))}
          </fieldset>
        </Card>
      ) : null}
      {save.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(save.error, t)}
        </p>
      ) : null}
      <output className="text-sm" data-testid="customize-saved">
        {showSaved ? t("core.dashboard.saved") : ""}
      </output>
      <div className="flex flex-wrap gap-3">
        {/* `aria-disabled` y no `disabled`: al guardar, el foco se queda en el botón. */}
        <Button aria-disabled={saving} className="aria-disabled:opacity-50" onClick={() => void send(changes())}>
          {t("common.save")}
        </Button>
        <Button variant="secondary" disabled={saving} onClick={() => setConfirmReset(true)}>
          {t("core.dashboard.reset")}
        </Button>
      </div>
      <ConfirmDialog
        open={confirmReset}
        title={t("core.dashboard.resetConfirm")}
        confirmLabel={t("core.dashboard.reset")}
        cancelLabel={t("common.cancel")}
        pending={saving}
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => void send({ dashboard: null, bar: null })}
      >
        <p>{t("core.dashboard.resetBody")}</p>
      </ConfirmDialog>
    </div>
  );
}
