import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useHouseholdModules, useSetModule } from "@fogarr/core/client";
import type { HouseholdModule } from "@fogarr/core/contract";
import { failureText } from "@/core/api";
import { can, MODULE_SETTINGS_ROUTES, type HouseholdView, type WebRegistry } from "@/core/household";
import { ConfirmDialog, Icon, SwitchField } from "@/ui";

/**
 * Módulos del hogar (RF-NUC-56 a 58): solo los que admite su tipo y existen en esta
 * instancia. Activar es inmediato; desactivar pide confirmación y avisa de que los datos
 * se conservan. Los ajustes de cada módulo están en su propia página: aquí solo se enlaza a ella
 * (RF-NUC-59).
 */
export function SettingsModulesPage({ household, registry }: { household: HouseholdView; registry: WebRegistry }) {
  const t = useTranslations();
  const router = useRouter();
  const { data, isPending } = useHouseholdModules(household.id);
  const set = useSetModule();
  const [target, setTarget] = useState<HouseholdModule | null>(null);
  const modules = (data?.items ?? []).filter((module) => module.allowed && registry.has(module.id));
  const descriptorOf = (moduleId: string) => registry.descriptors.find((descriptor) => descriptor.id === moduleId);
  const nameOf = (moduleId: string) => {
    const descriptor = descriptorOf(moduleId);
    return descriptor ? t(descriptor.nameKey) : moduleId;
  };

  function apply(module: HouseholdModule, enabled: boolean): void {
    set.mutate(
      { householdId: household.id, moduleId: module.id, enabled },
      {
        // La navegación y el panel salen del hogar de la guarda de la ruta: se relee.
        onSuccess: () => router.invalidate(),
        onSettled: () => setTarget(null),
      },
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="settings-modules">
      <p className="text-sm text-muted">{t("core.settings.modulesIntro")}</p>
      {isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {set.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(set.error, t)}
        </p>
      ) : null}
      {modules.map((module) => {
        const descriptor = descriptorOf(module.id);
        const settingsRoute = module.enabled && descriptor?.settings && can(household, descriptor.settings.permission) ? MODULE_SETTINGS_ROUTES[module.id] : undefined;
        return (
          <div key={module.id} className="flex flex-col">
            <SwitchField
              label={nameOf(module.id)}
              {...(descriptor ? { description: t(descriptor.descriptionKey), leading: <Icon name={descriptor.icon} /> } : {})}
              checked={module.enabled}
              disabled={set.isPending}
              data-module={module.id}
              onChange={(event) => (event.target.checked ? apply(module, true) : setTarget(module))}
            />
            {settingsRoute ? (
              <Link to={settingsRoute} params={{ householdId: household.id }} className="inline-flex min-h-11 items-center self-start px-3 text-sm text-primary hover:underline" data-module-settings={module.id}>
                {t("core.settings.moduleSettings", { name: nameOf(module.id) })}
              </Link>
            ) : null}
          </div>
        );
      })}
      <ConfirmDialog
        open={target !== null}
        title={t("core.settings.disableTitle", { name: target ? nameOf(target.id) : "" })}
        confirmLabel={t("core.settings.disable")}
        cancelLabel={t("common.cancel")}
        danger
        pending={set.isPending}
        onCancel={() => setTarget(null)}
        onConfirm={() => {
          if (target) apply(target, false);
        }}
      >
        <p>{t("core.settings.disableBody")}</p>
      </ConfirmDialog>
    </div>
  );
}
