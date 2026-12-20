import { describe, expect, it } from "vitest";
import { exportPollInterval, HOUSEHOLD_EXPORT_POLL_MS, householdExportPath, isExportInProgress } from "./use-household-export";

describe("RF-NUC-134 (cliente): estado y descarga de la exportación del hogar", () => {
  it("sondea solo mientras se prepara", () => {
    for (const status of ["PENDING", "RUNNING"]) {
      expect(isExportInProgress({ status }), status).toBe(true);
      expect(exportPollInterval({ status }), status).toBe(HOUSEHOLD_EXPORT_POLL_MS);
    }
    for (const status of ["READY", "FAILED", "EXPIRED"]) expect(exportPollInterval({ status }), status).toBe(false);
  });

  it("no sondea sin datos, sin exportación ni con un estado desconocido", () => {
    expect(exportPollInterval(undefined)).toBe(false);
    expect(exportPollInterval(null)).toBe(false);
    expect(exportPollInterval({ status: "PAUSED" })).toBe(false);
  });

  it("compone la ruta de descarga escapando los identificadores", () => {
    expect(householdExportPath("h1", "e1")).toBe("/households/h1/exports/e1/download");
    expect(householdExportPath("h/1", "e?1")).toBe("/households/h%2F1/exports/e%3F1/download");
  });
});
