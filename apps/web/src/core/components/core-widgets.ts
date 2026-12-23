import type { CoreWidget } from "@/core/household";

/**
 * Widgets del núcleo en el panel (RF-NUC-64 a): «Primeros pasos», solo mientras el miembro la
 * tenga abierta (RF-NUC-04), y «Próximamente», delante de los de los módulos, y «Actividad
 * reciente», detrás. Su título es `core.widget.<nombre>`.
 */
export const CORE_WIDGETS: readonly CoreWidget[] = [
  {
    id: "core.firstSteps",
    order: 1,
    size: "wide",
    permission: "core.household.read",
    visible: (household) => household.firstSteps === true,
    load: () => import("./first-steps-widget").then((module) => module.FirstStepsWidget),
  },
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
