import { describe, expect, it } from "@jest/globals";
import { API_REVISION } from "@fogarr/api/revision";
import { createDeviceApiClient, createPublicApiClient, mobileClientHeader } from "./client";

const META = {
  app: "fogarr",
  serverVersion: "0.1.0",
  api: { version: 1, revision: API_REVISION, minClientRevision: 1 },
  instanceName: "Casa",
  features: { push: "off", ocr: false, ephemeral: false, oidc: false, devicePairing: true },
};

function recorder() {
  const seen: Request[] = [];
  const fetch = async (request: Request) => {
    seen.push(request);
    return new Response(JSON.stringify(META), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { seen, fetch };
}

describe("RF-NUC-158: X-Fogarr-Client de la aplicación", () => {
  it("dice versión, plataforma, compilación y revisión de la API", () => {
    expect(mobileClientHeader({ version: "1.6.0", os: "ios", build: "57" })).toBe(`mobile/1.6.0 (ios; build 57; api ${API_REVISION})`);
    expect(mobileClientHeader({ version: "0.1.0", os: "android" })).toBe(`mobile/0.1.0 (android; api ${API_REVISION})`);
  });

  it("el cliente sin credencial la envía (con el idioma) y no envía Authorization", async () => {
    const { seen, fetch } = recorder();
    const client = createPublicApiClient({ serverUrl: "https://casa.ejemplo.org", identity: { version: "0.1.0", os: "android", build: "3" }, locale: "es", fetch });
    await expect(client.core.meta.get({})).resolves.toMatchObject({ instanceName: "Casa" });
    expect(seen[0]?.url).toBe("https://casa.ejemplo.org/api/v1/meta");
    expect(seen[0]?.headers.get("x-fogarr-client")).toBe(`mobile/0.1.0 (android; build 3; api ${API_REVISION})`);
    expect(seen[0]?.headers.get("accept-language")).toBe("es");
    expect(seen[0]?.headers.get("authorization")).toBeNull();
  });

  it("el cliente con credencial pasa cada petición por el fetch del dispositivo", async () => {
    const { seen, fetch } = recorder();
    const client = createDeviceApiClient({
      serverUrl: "https://ejemplo.org/fogarr",
      identity: { version: "0.1.0", os: "ios" },
      auth: {
        fetch: (request) => {
          request.headers.set("authorization", "Bearer fgd_a_prueba");
          return fetch(request);
        },
      },
    });
    await client.core.meta.get({});
    expect(seen[0]?.url).toBe("https://ejemplo.org/fogarr/api/v1/meta");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer fgd_a_prueba");
    expect(seen[0]?.headers.get("x-fogarr-client")).toContain("mobile/0.1.0 (ios;");
  });
});
