import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CALENDAR_FEED_TOKEN_PATTERN } from "@fogarr/core/kernel";
import { feedTokenLookup, generateFeedToken } from "./token";

describe("token de un feed ICS", () => {
  it("RF-NUC-105 (token): fgc_ + 43 caracteres base64url; se guarda el sha256 sin .ics y un prefijo de 8", () => {
    const token = generateFeedToken();
    expect(token.value).toMatch(/^fgc_[A-Za-z0-9_-]{43}$/);
    expect(CALENDAR_FEED_TOKEN_PATTERN.test(`${token.value}.ics`)).toBe(true);
    expect(token.hash).toBe(createHash("sha256").update(token.value).digest("hex"));
    expect(token.prefix).toBe(token.value.slice(0, 8));
    expect(generateFeedToken().value).not.toBe(token.value);
    expect(feedTokenLookup(`${token.value}.ics`)).toBe(token.hash);
  });

  it("RF-NUC-105 (token): sin la forma esperada no hay búsqueda", () => {
    const token = generateFeedToken().value;
    for (const value of [token, `${token}.ICS`, `${token}x.ics`, "fgc_corto.ics", `fgr_${token.slice(4)}.ics`]) expect(feedTokenLookup(value)).toBeNull();
  });
});
