import type { CoreWidget } from "@/core/household";

/**
 * Widgets del núcleo en el panel (RF-NUC-64 a): «Próximamente», delante de los de los módulos,
 * y «Actividad reciente», detrás. «Primeros pasos» llegará con RF-NUC-04. Su título es
 * `core.widget.<nombre>`.
 */
export const CORE_WIDGETS: readonly CoreWidget[] = [
  {
    id: "core.upcoming",
    order: 5,
    size: "wide",
    permission: "core.calendar.read",
    load: () => import("./upcoming-widget").then((module) => module.UpcomingWidget),
  },
  {
    id: "core.activity",
    order: 900,
    size: "wide",
    permission: "core.activity.read",
    load: () => import("./activity-widget").then((module) => module.ActivityWidget),
  },
];
