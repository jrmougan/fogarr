import { describe, expect, it } from "vitest";
import { clientKey, slidingVerdict, type RateLimitRule } from "./rate-limit";

const rule: RateLimitRule = { limit: 10, windowMs: 5 * 60_000 };
const at = (msIntoWindow: number) => new Date(rule.windowMs * 1000 + msIntoWindow);

describe("límite de peticiones: ventana deslizante", () => {
  it("permite hasta el límite y rechaza el siguiente", () => {
    expect(slidingVerdict(rule, { current: 10, previous: 0 }, at(1000)).allowed).toBe(true);
    const blocked = slidingVerdict(rule, { current: 11, previous: 0 }, at(1000));
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(299);
  });

  it("la ventana anterior pesa lo que aún solapa: no se duplica el cupo al cambiar de ventana", () => {
    // Recién empezada la ventana, 10 intentos de la anterior siguen contando casi enteros.
    expect(slidingVerdict(rule, { current: 1, previous: 10 }, at(1000)).allowed).toBe(false);
    // A mitad de ventana pesan la mitad: 5 + 5 = 10 cabe, 6 + 5 no.
    expect(slidingVerdict(rule, { current: 5, previous: 10 }, at(rule.windowMs / 2)).allowed).toBe(true);
    expect(slidingVerdict(rule, { current: 6, previous: 10 }, at(rule.windowMs / 2)).allowed).toBe(false);
  });
});

describe("clave de cliente", () => {
  it("IPv4 tal cual, también incrustada en IPv6", () => {
    expect(clientKey("203.0.113.7")).toBe("203.0.113.7");
    expect(clientKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it("IPv6 se agrupa por /64: cambiar los 64 bits bajos no abre un contador nuevo", () => {
    expect(clientKey("2001:db8:1:2:aaaa::1")).toBe(clientKey("2001:0db8:0001:0002:bbbb:cccc:dddd:eeee"));
    expect(clientKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(clientKey("2001:db8:1:3::1")).not.toBe(clientKey("2001:db8:1:2::1"));
    expect(clientKey("::1")).toBe("0:0:0:0::/64");
  });

  it("sin IP conocida todos comparten clave", () => {
    expect(clientKey(null)).toBe("unknown");
    expect(clientKey("")).toBe("unknown");
  });
});
