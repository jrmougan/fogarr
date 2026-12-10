import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "@jest/globals";
import { PAIR_STATE_PATTERN, PKCE_CHALLENGE_PATTERN, PKCE_VERIFIER_PATTERN } from "@fogarr/core/kernel";
import { base64UrlEncode, constantTimeEqual, createPairState, createPkcePair, pkceChallenge } from "./pkce";

const nodeRandom = (count: number) => new Uint8Array(randomBytes(count));
const nodeSha256 = async (ascii: string) => new Uint8Array(createHash("sha256").update(ascii, "ascii").digest());

describe("base64UrlEncode", () => {
  it("coincide con base64url de Node, sin relleno, para todas las longitudes", () => {
    for (let length = 0; length < 70; length += 1) {
      const bytes = nodeRandom(length);
      expect(base64UrlEncode(bytes)).toBe(Buffer.from(bytes).toString("base64url"));
    }
  });
});

describe("RF-NUC-153: PKCE S256 de la aplicación", () => {
  it("reproduce el vector de la RFC 7636 (apéndice B)", async () => {
    const octets = [116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212, 37, 77, 105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121];
    const verifier = base64UrlEncode(new Uint8Array(octets));
    expect(verifier).toBe("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
    expect(await pkceChallenge(verifier, nodeSha256)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("genera un verificador de 32 bytes aleatorios y su reto, con el formato que exige el servidor", async () => {
    const seen = new Set<string>();
    for (let index = 0; index < 20; index += 1) {
      const { verifier, challenge } = await createPkcePair(nodeRandom, nodeSha256);
      expect(verifier).toMatch(PKCE_VERIFIER_PATTERN);
      expect(verifier).toHaveLength(43);
      expect(challenge).toMatch(PKCE_CHALLENGE_PATTERN);
      expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
      expect(challenge).not.toBe(verifier);
      seen.add(verifier);
    }
    expect(seen.size).toBe(20);
  });

  it("pide los bytes al generador que se le da y falla si devuelve menos", async () => {
    const asked: number[] = [];
    await createPkcePair((count) => {
      asked.push(count);
      return nodeRandom(count);
    }, nodeSha256);
    expect(asked).toEqual([32]);
    await expect(createPkcePair(() => new Uint8Array(8), nodeSha256)).rejects.toThrow();
    expect(() => createPairState(() => new Uint8Array(0))).toThrow();
  });

  it("rechaza un verificador fuera de la RFC", async () => {
    await expect(pkceChallenge("corto", nodeSha256)).rejects.toThrow();
    await expect(pkceChallenge(`${"a".repeat(43)}+`, nodeSha256)).rejects.toThrow();
  });

  it("el state es aleatorio, de 43 caracteres y con el formato que acepta /pair", () => {
    const states = new Set(Array.from({ length: 20 }, () => createPairState(nodeRandom)));
    expect(states.size).toBe(20);
    for (const state of states) {
      expect(state).toMatch(PAIR_STATE_PATTERN);
      expect(state).toHaveLength(43);
    }
  });

  it("compara el state sin fijarse en dónde está la primera diferencia", () => {
    const state = createPairState(nodeRandom);
    expect(constantTimeEqual(state, state)).toBe(true);
    expect(constantTimeEqual(state, `${state.slice(0, 42)}${state[42] === "A" ? "B" : "A"}`)).toBe(false);
    expect(constantTimeEqual(state, state.slice(0, 42))).toBe(false);
    expect(constantTimeEqual(state, `${state}x`)).toBe(false);
    expect(constantTimeEqual(state, "")).toBe(false);
  });
});
