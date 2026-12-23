// API pública de `@/core/activity`: lectura (02-arquitectura-modular.md, apartado 6.7) y purga
// por antigüedad (RF-NUC-114).
// Las entradas las escribe el bus de eventos (`@/core/events`) para todo evento con
// `audit: true`: aquí no hay ninguna función que escriba.
export { configureActivity, loadActivityVisibility, whereActivityVisible, type ActivityConfig, type ActivityVisibilityRule } from "./visibility";
export { listActivity, type ListActivityOptions } from "./activity.service";
export { activityPruneJob, pruneActivity, type ActivityPruneOptions } from "./prune";
