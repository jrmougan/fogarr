import { useTranslations } from "use-intl";
import type { ModuleDescriptor } from "@fogarr/core/kernel";
import { Card, Icon } from "@/ui";

/** Pantalla provisional de un módulo en la web: identidad, nivel sin conexión y especificación. */
export function ModulePlaceholderPage({ descriptor, specFile }: { descriptor: ModuleDescriptor; specFile: string }) {
  const t = useTranslations();
  return (
    <div className="flex flex-col gap-4" data-testid={`module-${descriptor.id}`}>
      <header className="flex items-center gap-3">
        <Icon name={descriptor.icon} size={28} className="text-primary" />
        <div>
          <h1 className="text-xl font-bold">{t("core.module.placeholderTitle", { name: t(descriptor.nameKey) })}</h1>
          <p className="text-sm text-muted">{t(descriptor.descriptionKey)}</p>
        </div>
      </header>
      <Card>
        <p>{t("core.module.placeholderBody")}</p>
        <p className="text-sm text-muted">
          {t("common.specification")}: docs/spec/{specFile}
        </p>
        <p className="text-sm text-muted">{t(`core.module.offline.${descriptor.offline.level}`)}</p>
      </Card>
    </div>
  );
}
