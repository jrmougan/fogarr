import { describe, expect, it } from "vitest";
import messages from "../i18n/es.json";
import { SERVICE_TEMPLATE_KEYS, serviceTemplatesFor } from "./service-templates";

const keys = (type: string, fuelType: string, tracksOdometer = true) => serviceTemplatesFor({ type, fuelType, tracksOdometer }).map((template) => template.key);

describe("plantillas de mantenimiento", () => {
  it("RF-VEH-15 a: a un coche eléctrico no se le ofrecen aceite, bujías ni correa", () => {
    expect(keys("CAR", "GASOLINE")).toEqual(expect.arrayContaining(["engineOil", "sparkPlugs", "timingBelt"]));
    for (const key of ["engineOil", "sparkPlugs", "timingBelt", "fuelFilter", "airFilter"]) expect(keys("CAR", "ELECTRIC")).not.toContain(key);
    expect(keys("CAR", "ELECTRIC")).toEqual(expect.arrayContaining(["tyres", "brakeFluid", "cabinFilter"]));
    expect(keys("CAR", "DIESEL")).not.toContain("sparkPlugs");
  });

  it("RF-VEH-15: cada tipo recibe lo suyo, una vez; sin cuentakilómetros, solo por tiempo", () => {
    expect(keys("BICYCLE", "NONE", false)).toEqual(["bikeService", "bikeChain", "bikeBrakes"]);
    expect(new Set(keys("MOTORCYCLE", "GASOLINE")).size).toBe(keys("MOTORCYCLE", "GASOLINE").length);
    const untracked = serviceTemplatesFor({ type: "MOTORCYCLE", fuelType: "GASOLINE", tracksOdometer: false });
    expect(untracked.every((template) => template.intervalKm === null && template.intervalMonths !== null)).toBe(true);
    expect(keys("HOVERCRAFT", "GASOLINE")).toEqual([]);
  });

  it("RF-VEH-15 d: cada clave tiene su nombre", () => {
    expect(Object.keys(messages.vehicles.serviceTemplate).sort()).toEqual([...SERVICE_TEMPLATE_KEYS].sort());
  });
});
