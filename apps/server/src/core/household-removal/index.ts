// API pública de `@/core/household-removal`: borrar un hogar y sus ficheros (RF-NUC-28).
export { configureHouseholdRemoval, type HouseholdRemovalConfig } from "./config";
export { deleteHousehold } from "./delete-household";
export { householdFilesPurgeJob, purgeHouseholdFiles, PURGE_FILES_JOB, REMOVAL_GRACE_MS, requestFilePurge, type PurgeFilesResult } from "./purge-files";
export { removeHousehold } from "./removal.service";
export { retryOnDeadlock } from "./retry";
export { householdRemoveDueJob, listPendingRemovals, REMOVAL_DELAY_MS, removeDueHouseholds, REMOVE_DUE_JOB, restoreHousehold } from "./schedule";
