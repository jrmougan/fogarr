import { describe, expect, it } from "vitest";
import { defaultHouseholdId, safeRedirect, type Session } from "./session";

describe("safeRedirect", () => {
  it("acepta rutas internas, con su consulta y su ancla", () => {
    expect(safeRedirect("/h/abc/expenses?mes=2026-12#fila")).toBe("/h/abc/expenses?mes=2026-12#fila");
    expect(safeRedirect("/")).toBe("/");
  });

  it("descarta todo lo que pueda salir de este origen", () => {
    for (const value of ["https://otra.web/", "//otra.web/x", "/\\otra.web", "\\\\otra.web", "javascript:alert(1)", "otra.web", "/\t/otra.web", "/\n/otra.web", "", null, undefined, 7]) {
      expect(safeRedirect(value), String(value)).toBeNull();
    }
  });

  it("no vuelve a las pantallas de acceso", () => {
    expect(safeRedirect("/login")).toBeNull();
    expect(safeRedirect("/login?redirect=/login")).toBeNull();
    expect(safeRedirect("/setup")).toBeNull();
  });
});

describe("defaultHouseholdId", () => {
  const session = (households: Session["households"]): Session => ({
    id: "u1",
    name: "Ana",
    email: "ana@fogarr.test",
    image: null,
    locale: null,
    isInstanceAdmin: true,
    households,
  });

  it("prefiere el primer hogar HOME activo al personal", () => {
    expect(
      defaultHouseholdId(
        session([
          { id: "p", name: "Personal", type: "PERSONAL", status: "ACTIVE", role: "OWNER" },
          { id: "archivado", name: "Vieja", type: "HOME", status: "ARCHIVED", role: "OWNER" },
          { id: "casa", name: "Casa", type: "HOME", status: "ACTIVE", role: "OWNER" },
        ]),
      ),
    ).toBe("casa");
  });

  it("sin hogar HOME, el personal; sin hogares, ninguno", () => {
    expect(defaultHouseholdId(session([{ id: "p", name: "Personal", type: "PERSONAL", status: "ACTIVE", role: "OWNER" }]))).toBe("p");
    expect(defaultHouseholdId(session([]))).toBeNull();
  });

  it("RF-NUC-23 (hogares del usuario y último hogar): `/` lleva al último hogar si el usuario sigue siendo miembro; si no, al HOME más antiguo; si no hay, al personal", () => {
    const households: Session["households"] = [
      { id: "p", name: "Personal", type: "PERSONAL", status: "ACTIVE", role: "OWNER" },
      { id: "casa", name: "Casa", type: "HOME", status: "ACTIVE", role: "OWNER" },
      { id: "piso", name: "Piso", type: "GROUP", status: "ACTIVE", role: "MEMBER" },
      { id: "nueva", name: "Casa nueva", type: "HOME", status: "ACTIVE", role: "OWNER" },
    ];
    expect(defaultHouseholdId(session(households), "piso")).toBe("piso");
    expect(defaultHouseholdId(session(households), "p")).toBe("p");
    // Un hogar del que ya no es miembro (o un valor manipulado) se ignora.
    expect(defaultHouseholdId(session(households), "ajeno")).toBe("casa");
    expect(defaultHouseholdId(session(households), null)).toBe("casa");
    expect(defaultHouseholdId(session(households.slice(0, 1)), "ajeno")).toBe("p");
  });
});
