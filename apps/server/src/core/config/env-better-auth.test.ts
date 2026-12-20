import { describe, expect, it } from "vitest";
import { EnvError, loadEnv } from "./env";

describe("variables propias de Better Auth", () => {
  it("RF-NUC-15 (secreto): BETTER_AUTH_SECRETS impide arrancar, porque sustituiría a FOGARR_SECRET", () => {
    const valid = { DATABASE_URL: "postgresql://u:p@db/f", FOGARR_URL: "https://casa.test", FOGARR_SECRET: "x1-0123456789abcdef0123456789abcdef0123456789" };
    expect(() => loadEnv(valid)).not.toThrow();
    expect(() => loadEnv({ ...valid, BETTER_AUTH_SECRETS: "1:otro" })).toThrow(EnvError);
  });
});
