import type { CoreWidget } from "@/core/household";

/**
 * Widgets del núcleo en el panel (RF-NUC-64 a). Hoy solo «Actividad reciente», detrás de
 * los de los módulos; «Próximamente» llegará con los recordatorios y «Primeros pasos» con
 * RF-NUC-04. Su título es `core.widget.<nombre>`.
 */
export const CORE_WIDGETS: readonly CoreWidget[] = [
  {
    id: "core.activity",
    order: 900,
    size: "wide",
    permission: "core.activity.read",
    load: () => import("./activity-widget").then((module) => module.ActivityWidget),
  },
];
