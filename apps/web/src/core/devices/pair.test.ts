import { describe, expect, it } from "vitest";
import { buildPairReturnUrl } from "@fogarr/core/kernel";
import { readPairRequest } from "./pair";

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const query = (values: Record<string, string>) => `?${new URLSearchParams(values).toString()}`;
const valid = { challenge: CHALLENGE, state: "estado-1234", device: "Pixel 9 de Ana", platform: "android" };

describe("petición de emparejamiento de /pair", () => {
  it("RF-NUC-153 (parámetros de /pair): lee el reto, el estado, el nombre y la plataforma, y normaliza la plataforma", () => {
    expect(readPairRequest(query(valid))).toEqual({ challenge: CHALLENGE, state: "estado-1234", device: "Pixel 9 de Ana", platform: "ANDROID" });
    expect(readPairRequest(query({ ...valid, platform: "iOS", method: "S256" }))).toMatchObject({ platform: "IOS", method: "S256" });
    expect(readPairRequest(query({ ...valid, device: "  Móvil «de casa»  " }))?.device).toBe("Móvil «de casa»");
  });

  it("RF-NUC-153 (parámetros de /pair): sin algún dato, con uno mal formado, repetido o con otro método PKCE, no hay petición que aprobar", () => {
    const bad: Record<string, string>[] = [
      {},
      { ...valid, challenge: "" },
      { ...valid, challenge: "corto" },
      { ...valid, challenge: `${CHALLENGE}=` },
      { ...valid, state: "" },
      { ...valid, state: "con espacios dentro" },
      { ...valid, state: "x&y=z#a" },
      { ...valid, state: "s".repeat(129) },
      { ...valid, device: "" },
      { ...valid, device: "   " },
      { ...valid, device: "x".repeat(61) },
      { ...valid, platform: "windows" },
      { ...valid, method: "plain" },
    ];
    for (const values of bad) expect(readPairRequest(query(values)), JSON.stringify(values)).toBeNull();
    const { device: _device, ...withoutDevice } = valid;
    expect(readPairRequest(query(withoutDevice))).toBeNull();
    expect(readPairRequest(`${query(valid)}&device=Otro`)).toBeNull();
    expect(readPairRequest(`${query(valid)}&state=otro-estado-1`)).toBeNull();
  });

  it("RF-NUC-153 (destino fijo, sin redirección abierta): ningún parámetro de la URL cambia a dónde se vuelve; solo se admite fogarr://pair", () => {
    // Intentos de colar un destino: la página no los lee, y el estado solo admite caracteres inocuos.
    const hostile = { ...valid, redirect_uri: "https://malo.example/", redirect: "//malo.example", return: "javascript:alert(1)", next: "https://malo.example" };
    const request = readPairRequest(query(hostile));
    expect(request).toEqual({ challenge: CHALLENGE, state: "estado-1234", device: "Pixel 9 de Ana", platform: "ANDROID" });
    const target = new URL(buildPairReturnUrl("codigo-de-prueba", request?.state ?? ""));
    expect(target.protocol).toBe("fogarr:");
    expect(target.host).toBe("pair");
    expect([...target.searchParams.keys()]).toEqual(["code", "state"]);
    expect(target.href).toBe("fogarr://pair?code=codigo-de-prueba&state=estado-1234");
    for (const state of ["https://malo.example", "//malo.example", "x/../y", "a?b", "a#b", "a&redirect=1"]) {
      expect(readPairRequest(query({ ...valid, state })), state).toBeNull();
    }
  });
});
