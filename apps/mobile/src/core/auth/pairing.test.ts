import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it, jest } from "@jest/globals";
import { buildPairReturnUrl } from "@fogarr/core/kernel";
import type { DeviceCredentials } from "@fogarr/core/contract";
import { createPairingFlow, PAIR_FLOW_TTL_MS, pairFailureOf, type RedeemCode } from "./pairing";

const nodeRandom = (count: number) => new Uint8Array(randomBytes(count));
const nodeSha256 = async (ascii: string) => new Uint8Array(createHash("sha256").update(ascii, "ascii").digest());
const SERVER = "https://casa.ejemplo.org";
const DEVICE = { name: "Pixel 9", platform: "ANDROID" as const, appVersion: "0.1.0" };
const CODE = "k".repeat(43);

const CREDENTIALS: DeviceCredentials = {
  deviceId: "dev_1",
  accessToken: `fgd_a_${"a".repeat(43)}`,
  accessTokenExpiresAt: "2026-12-10T12:00:00.000Z",
  refreshToken: `fgd_r_${"r".repeat(43)}`,
  user: { id: "u1", name: "Ana", email: "ana@ejemplo.org", locale: "es" },
};

function setup(options: { redeem?: RedeemCode } = {}) {
  let clock = 1_000_000;
  const redeem = jest.fn<RedeemCode>(options.redeem ?? (async ({ serverUrl }) => ({ serverUrl, credentials: CREDENTIALS })));
  const flow = createPairingFlow({ random: nodeRandom, sha256: nodeSha256, redeem, now: () => clock });
  const params = (pairUrl: string) => new URL(pairUrl).searchParams;
  return { flow, redeem, params, advance: (ms: number) => (clock += ms) };
}

describe("RF-NUC-153: flujo A desde la aplicación", () => {
  it("abre /pair del servidor escrito por el usuario y canjea con el verificador cuyo reto envió", async () => {
    const { flow, redeem, params } = setup();
    const { pairUrl } = await flow.start(SERVER, DEVICE);
    expect(pairUrl.startsWith(`${SERVER}/pair?`)).toBe(true);
    const query = params(pairUrl);
    expect(query.get("device")).toBe("Pixel 9");
    expect(query.get("platform")).toBe("android");
    const state = query.get("state") as string;

    const outcome = await flow.handleReturn(buildPairReturnUrl(CODE, state));
    expect(outcome).toEqual({ ok: true, result: { serverUrl: SERVER, credentials: CREDENTIALS } });
    expect(redeem).toHaveBeenCalledTimes(1);
    const call = redeem.mock.calls[0]?.[0];
    expect(call?.serverUrl).toBe(SERVER);
    expect(call?.code).toBe(CODE);
    // El verificador nunca salió en la URL de ida, y su reto es el que se envió.
    expect(pairUrl).not.toContain(call?.codeVerifier as string);
    expect(createHash("sha256").update(call?.codeVerifier as string).digest("base64url")).toBe(query.get("challenge"));
  });

  it("ignora una vuelta sin emparejamiento en curso, con otro state o caducada", async () => {
    const { flow, redeem, params, advance } = setup();
    expect(flow.handleReturn(buildPairReturnUrl(CODE, "x".repeat(43)))).toBeNull();

    const { pairUrl } = await flow.start(SERVER, DEVICE);
    const state = params(pairUrl).get("state") as string;
    expect(flow.handleReturn(buildPairReturnUrl(CODE, `${state.slice(0, 42)}${state[42] === "A" ? "B" : "A"}`))).toBeNull();
    expect(flow.isPending()).toBe(true);

    advance(PAIR_FLOW_TTL_MS + 1);
    expect(flow.isPending()).toBe(false);
    expect(flow.handleReturn(buildPairReturnUrl(CODE, state))).toBeNull();
    expect(redeem).not.toHaveBeenCalled();
  });

  it("ignora un QR o cualquier otro enlace como si fuera la vuelta", async () => {
    const { flow, redeem } = setup();
    await flow.start(SERVER, DEVICE);
    expect(flow.handleReturn("fogarr://pair?server=https%3A%2F%2Fotro.example&code=ABCD2345")).toBeNull();
    expect(flow.handleReturn("https://casa.ejemplo.org/pair")).toBeNull();
    expect(redeem).not.toHaveBeenCalled();
  });

  it("consume el flujo una sola vez: la vuelta duplicada recibe el mismo resultado sin otro canje", async () => {
    const { flow, redeem, params } = setup();
    const { pairUrl } = await flow.start(SERVER, DEVICE);
    const link = buildPairReturnUrl(CODE, params(pairUrl).get("state") as string);
    const first = flow.handleReturn(link);
    const second = flow.handleReturn(link);
    expect(second).toBe(first);
    await first;
    expect(redeem).toHaveBeenCalledTimes(1);
    expect(flow.isPending()).toBe(false);
  });

  it("un flujo nuevo invalida el anterior, y cancelar hace que la vuelta se ignore", async () => {
    const { flow, params } = setup();
    const old = params((await flow.start(SERVER, DEVICE)).pairUrl).get("state") as string;
    const current = params((await flow.start(SERVER, DEVICE)).pairUrl).get("state") as string;
    expect(current).not.toBe(old);
    expect(flow.handleReturn(buildPairReturnUrl(CODE, old))).toBeNull();
    flow.cancel();
    expect(flow.handleReturn(buildPairReturnUrl(CODE, current))).toBeNull();
  });

  it("traduce los errores del canje sin propagar nada del servidor", async () => {
    const failing = (error: unknown): RedeemCode => async () => {
      throw error;
    };
    const cases: Array<[unknown, string]> = [
      [{ status: 403, code: "PAIRING_CODE_INVALID" }, "code-invalid"],
      [{ status: 403, code: "FEATURE_DISABLED" }, "disabled"],
      [{ status: 429, code: "RATE_LIMITED" }, "rate-limited"],
      [{ status: 426, code: "CLIENT_TOO_OLD" }, "client-too-old"],
      [new TypeError("Network request failed"), "unreachable"],
      [{ status: 502 }, "unreachable"],
      [{ status: 422, code: "VALIDATION_ERROR" }, "unknown"],
    ];
    for (const [error, reason] of cases) {
      const { flow, params } = setup({ redeem: failing(error) });
      const { pairUrl } = await flow.start(SERVER, DEVICE);
      await expect(flow.handleReturn(buildPairReturnUrl(CODE, params(pairUrl).get("state") as string))).resolves.toEqual({ ok: false, reason });
    }
    expect(pairFailureOf(null)).toBe("unknown");
  });
});

describe("RF-NUC-154: flujo B (código del QR o tecleado)", () => {
  it("canjea sin verificador, con el nombre y la plataforma del dispositivo", async () => {
    const { flow, redeem } = setup();
    await expect(flow.redeemCode(SERVER, "ABCD2345", DEVICE)).resolves.toMatchObject({ ok: true });
    expect(redeem).toHaveBeenCalledWith({ serverUrl: SERVER, code: "ABCD2345", device: DEVICE });
  });
});
