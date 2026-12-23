import { describe, expect, it } from "vitest";
import { SSO_ERRORS } from "@fogarr/core/contract";
import { loginSearch, ssoErrorSearch } from "./search";

describe("parámetros de /login", () => {
  it("RF-NUC-15 (vuelta del SSO): `twoFactor=1` abre el segundo paso, con el destino; otro valor se descarta", () => {
    expect(loginSearch({ twoFactor: 1, redirect: "/pair?a=1&b=2" })).toEqual({ twoFactor: 1, redirect: "/pair?a=1&b=2" });
    expect(loginSearch({ twoFactor: "1" })).toEqual({ twoFactor: 1 });
    for (const twoFactor of [0, "0", true, "si", undefined]) expect(loginSearch({ twoFactor })).toEqual({});
  });

  it("RF-NUC-16 (mensaje claro): admite los errores de la lista cerrada; uno desconocido es el genérico", () => {
    for (const ssoError of SSO_ERRORS) expect(ssoErrorSearch({ ssoError })).toEqual({ ssoError });
    expect(ssoErrorSearch({ ssoError: "<b>otro</b>" })).toEqual({ ssoError: "failed" });
    expect(ssoErrorSearch({})).toEqual({});
  });

  it("RF-NUC-17 (web): `accountDeleted=1` avisa de que la cuenta se ha borrado; otro valor se descarta", () => {
    expect(loginSearch({ accountDeleted: 1 })).toEqual({ accountDeleted: 1 });
    for (const accountDeleted of [0, "si", true, undefined]) expect(loginSearch({ accountDeleted })).toEqual({});
  });

  it("descarta un destino externo y cualquier otro parámetro", () => {
    expect(loginSearch({ redirect: "https://otra.web/", error: "x" })).toEqual({});
  });
});
