// API pública de `@/core/activity`: SOLO lectura (02-arquitectura-modular.md, apartado 6.7).
// Las entradas las escribe el bus de eventos (`@/core/events`) para todo evento con
// `audit: true`: aquí no hay ninguna función que escriba.
export { configureActivity, loadActivityVisibility, whereActivityVisible, type ActivityConfig, type ActivityVisibilityRule } from "./visibility";
export { listActivity, type ListActivityOptions } from "./activity.service";
