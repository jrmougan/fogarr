import { describe, expect, it } from "vitest";
import { ssoAccountName } from "./sso.service";

describe("nombre de una cuenta creada por SSO", () => {
  it("RF-NUC-16 (alta automática): el nombre del proveedor va saneado y acotado; sin él, sale del correo", () => {
    expect(ssoAccountName("  Ana\n\u202e  Pérez\u0000 ", "ana@x.test")).toBe("Ana Pérez");
    expect(ssoAccountName("a".repeat(200), "ana@x.test")).toHaveLength(60);
    expect(ssoAccountName(`${"a".repeat(59)}😀`, "ana@x.test")).toBe("a".repeat(59));
    for (const name of [null, "", " \n\u200b "]) expect(ssoAccountName(name, "ana.perez@x.test")).toBe("ana.perez");
  });
});
