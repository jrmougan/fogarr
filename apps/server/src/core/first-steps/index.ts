// API pública de `@/core/first-steps`: primeros pasos de un miembro (docs/spec/01-nucleo.md, RF-NUC-04).
export { closeFirstSteps, getFirstSteps, isFirstStepsOpen, type FirstStepsOptions } from "./first-steps.service";
export { FIRST_STEPS_OPEN, openedUnlessKnown } from "./state";
