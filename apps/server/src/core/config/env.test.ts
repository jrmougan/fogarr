import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deriveSecret, EnvError, expandFileVariables, getPublicConfig, insecureUrlWarning, loadEnv, toAuthEnv } from "./env";

const valid = {
  FOGARR_URL: "https://fogarr.midominio.test",
  FOGARR_SECRET: "x".repeat(48),
  DATABASE_URL: "postgresql://fogarr:clave@db:5432/fogarr",
};

describe("loadEnv", () => {
  it("acepta el entorno mínimo y aplica los valores por defecto", () => {
    const env = loadEnv(valid);
    expect(env.FOGARR_DEFAULT_LOCALE).toBe("es");
    expect(env.FOGARR_DEFAULT_TIMEZONE).toBe("Europe/Madrid");
    expect(env.FOGARR_MAX_MEMBERS).toBe(20);
    expect(env.FOGARR_PUSH).toBe("expo");
    expect(env.FOGARR_PUSH_CONTENT).toBe("generic");
    expect(env.FOGARR_DISABLED_MODULES).toEqual([]);
  });

  it("no arranca si falta algo obligatorio y explica por qué", () => {
    expect(() => loadEnv({})).toThrow(EnvError);
    try {
      loadEnv({ ...valid, FOGARR_SECRET: undefined });
    } catch (error) {
      expect((error as EnvError).problems.join("\n")).toContain("FOGARR_SECRET");
    }
  });

  it("explica en español qué variable obligatoria falta", () => {
    try {
      loadEnv({});
      expect.unreachable("debería haber lanzado");
    } catch (error) {
      const problems = (error as EnvError).problems;
      expect(problems.map((problem) => problem.split(":")[0])).toEqual(["FOGARR_URL", "FOGARR_SECRET", "DATABASE_URL"]);
      for (const problem of problems) {
        expect(problem).toContain(": falta: ");
        expect(problem).not.toMatch(/Invalid input|expected string/);
      }
    }
  });

  it("rechaza la URL de ejemplo de .env.example y una que no es una URL", () => {
    for (const url of ["https://casa.ejemplo.org", "https://CASA.ejemplo.org:8443/"]) {
      expect(() => loadEnv({ ...valid, FOGARR_URL: url })).toThrow(/dirección de ejemplo/);
    }
    expect(() => loadEnv({ ...valid, FOGARR_URL: "casa" })).toThrow(/URL pública/);
  });

  it("rechaza secretos cortos o de ejemplo", () => {
    expect(() => loadEnv({ ...valid, FOGARR_SECRET: "corto" })).toThrow(EnvError);
    expect(() => loadEnv({ ...valid, FOGARR_SECRET: "CAMBIA-ESTO-por-un-valor-aleatorio-largo" })).toThrow(
      EnvError,
    );
  });

  it("rechaza la contraseña de ejemplo de PostgreSQL", () => {
    for (const password of ["CAMBIA-ESTO", "change-me", "cambia-esto"]) {
      try {
        loadEnv({ ...valid, DATABASE_URL: `postgresql://fogarr:${password}@db:5432/fogarr` });
        expect.unreachable("debería haber lanzado");
      } catch (error) {
        expect(error).toBeInstanceOf(EnvError);
        expect((error as EnvError).problems.join("\n")).toContain("POSTGRES_PASSWORD");
      }
    }
    // Una URL sin contraseña (socket, confianza local) o con una real se acepta.
    expect(loadEnv({ ...valid, DATABASE_URL: "postgresql://fogarr@localhost/fogarr" }).DATABASE_URL).toContain("localhost");
  });

  it("lee los secretos de <NOMBRE>_FILE", () => {
    const files: Record<string, string> = {
      "/run/secrets/secret": `${"s".repeat(48)}\n`,
      "/run/secrets/db": "postgresql://fogarr:una-clave-larga@db:5432/fogarr\n",
    };
    const readFile = (path: string) => {
      const content = files[path];
      if (content === undefined) throw new Error("ENOENT");
      return content;
    };
    const env = loadEnv(
      { FOGARR_URL: valid.FOGARR_URL, FOGARR_SECRET_FILE: "/run/secrets/secret", DATABASE_URL_FILE: "/run/secrets/db" },
      readFile,
    );
    expect(env.FOGARR_SECRET).toBe("s".repeat(48));
    expect(env.DATABASE_URL).toBe("postgresql://fogarr:una-clave-larga@db:5432/fogarr");
    expect(() => loadEnv({ ...valid, FOGARR_SECRET_FILE: "/run/secrets/secret" }, readFile)).toThrow(/no las dos/);
    expect(() => loadEnv({ ...valid, FOGARR_SECRET: undefined, FOGARR_SECRET_FILE: "/no/existe" }, readFile)).toThrow(
      /no se puede leer/,
    );
    expect(expandFileVariables({ DATABASE_URL_FILE: "/run/secrets/db" }, readFile)["DATABASE_URL"]).toContain("@db:5432");
  });

  it("valida la lista de módulos retirados", () => {
    expect(loadEnv({ ...valid, FOGARR_DISABLED_MODULES: "pets, vehicles" }).FOGARR_DISABLED_MODULES).toEqual([
      "pets",
      "vehicles",
    ]);
    expect(() => loadEnv({ ...valid, FOGARR_DISABLED_MODULES: "pets,nope" })).toThrow(EnvError);
  });
});

describe("RF-NUC-01 (validación): el entorno se valida al arrancar", () => {
  /** El valor de `FOGARR_SECRET` (o de la variable pedida) en `.env.example`, tal como lo copia quien instala. */
  function exampleValue(name: string): string {
    const example = readFileSync(join(import.meta.dirname, "../../../../../.env.example"), "utf8");
    const value = new RegExp(`^${name}=(.*)$`, "m").exec(example)?.[1];
    if (value === undefined) throw new Error(`.env.example no define ${name}`);
    return value;
  }

  /** Problemas con los que el proceso se niega a arrancar (lista vacía si arranca). */
  function problemsOf(source: Record<string, string | undefined>): string[] {
    try {
      loadEnv(source);
      return [];
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      return (error as EnvError).problems;
    }
  }

  it("con FOGARR_SECRET ausente, de menos de 32 bytes o igual al de .env.example no arranca, y el mensaje en español nombra la variable", () => {
    const cases: Array<[string | undefined, RegExp]> = [
      [undefined, /falta/],
      ["", /mínimo 32 caracteres/],
      ["x".repeat(31), /mínimo 32 caracteres/],
      [exampleValue("FOGARR_SECRET"), /mínimo 32 caracteres|valor de ejemplo/],
      // El valor de ejemplo alargado hasta pasar de 32 sigue siendo de ejemplo.
      [`${exampleValue("FOGARR_SECRET")}-${"x".repeat(40)}`, /valor de ejemplo/],
    ];
    for (const [secret, reason] of cases) {
      const problems = problemsOf({ ...valid, FOGARR_SECRET: secret });
      // Puede haber más de un motivo (corto Y de ejemplo), pero todos son de esa variable.
      expect(problems.length, String(secret)).toBeGreaterThan(0);
      for (const problem of problems) expect(problem, String(secret)).toMatch(/^FOGARR_SECRET: /);
      expect(problems.join("\n"), String(secret)).toMatch(reason);
      expect(problems.join("\n"), String(secret)).not.toMatch(/Invalid|expected|Too small/);
      // El mensaje con el que termina el proceso (`main.ts` lo escribe y sale con código 3).
      const message = (() => {
        try {
          loadEnv({ ...valid, FOGARR_SECRET: secret });
          return "";
        } catch (error) {
          return (error as Error).message;
        }
      })();
      expect(message).toContain("FOGARR_SECRET");
      // Nunca repite el secreto.
      if (secret) expect(message).not.toContain(secret);
    }
  });

  it("el .env.example sin editar no arranca: nombra cada variable que hay que cambiar", () => {
    const password = exampleValue("POSTGRES_PASSWORD");
    const problems = problemsOf({
      FOGARR_URL: exampleValue("FOGARR_URL"),
      FOGARR_SECRET: exampleValue("FOGARR_SECRET"),
      DATABASE_URL: `postgresql://fogarr:${password}@db:5432/fogarr`,
    });
    expect([...new Set(problems.map((problem) => problem.split(":")[0]))]).toEqual(["FOGARR_URL", "FOGARR_SECRET", "DATABASE_URL"]);
    expect(problems.join("\n")).toContain("POSTGRES_PASSWORD");
  });

  it("con el .env mínimo (URL, secreto y contraseña de PostgreSQL) arranca con los valores por defecto", () => {
    const env = loadEnv({
      FOGARR_URL: "https://fogarr.midominio.test",
      FOGARR_SECRET: "k7Qw2ZrT9bVx4LmN8pHs1JdF6gYc3AeU5oRi0WtB",
      DATABASE_URL: "postgresql://fogarr:9f2c7a1e5b8d4c6f0a3e7b1d@db:5432/fogarr",
    });
    expect(env.PORT).toBe(3000);
    expect(env.FOGARR_REGISTRATION).toBe("invite");
  });
});

describe("getPublicConfig", () => {
  it("funciona sin las variables obligatorias", () => {
    expect(getPublicConfig({})).toMatchObject({ instanceName: "fogarr", push: "off", ocrEnabled: false });
    expect(getPublicConfig({ FOGARR_INSTANCE_NAME: "Casa", FOGARR_OCR_PROVIDER: "gemini" })).toMatchObject({
      instanceName: "Casa",
      ocrEnabled: true,
    });
  });
});

describe("autenticación: secreto derivado y cookies", () => {
  const base = { DATABASE_URL: valid.DATABASE_URL, FOGARR_SECRET: valid.FOGARR_SECRET };

  it("deriva una clave distinta por propósito y nunca usa el secreto tal cual", () => {
    const auth = deriveSecret(base.FOGARR_SECRET, "auth");
    expect(auth).toBe(deriveSecret(base.FOGARR_SECRET, "auth"));
    expect(auth).not.toBe(deriveSecret(base.FOGARR_SECRET, "feed"));
    expect(auth).not.toBe(deriveSecret("t".repeat(48), "auth"));
    expect(auth).not.toContain(base.FOGARR_SECRET);
    expect(auth.length).toBeGreaterThanOrEqual(43);
  });

  it("la cookie lleva Secure salvo con FOGARR_INSECURE_COOKIES=true", () => {
    const https = toAuthEnv(loadEnv({ ...base, FOGARR_URL: "https://fogarr.midominio.test/" }));
    expect(https).toMatchObject({ publicUrl: "https://fogarr.midominio.test", publicOrigin: "https://fogarr.midominio.test", secureCookies: true });
    expect(https.secret).not.toBe(base.FOGARR_SECRET);
    expect(toAuthEnv(loadEnv({ ...base, FOGARR_URL: "http://192.168.1.20:3000" })).secureCookies).toBe(true);
    expect(toAuthEnv(loadEnv({ ...base, FOGARR_URL: "http://192.168.1.20:3000", FOGARR_INSECURE_COOKIES: "true" })).secureCookies).toBe(false);
  });

  it("avisa de una URL http sin FOGARR_INSECURE_COOKIES, salvo en la propia máquina", () => {
    const warning = (FOGARR_URL: string, FOGARR_INSECURE_COOKIES = false) => insecureUrlWarning({ FOGARR_URL, FOGARR_INSECURE_COOKIES });
    expect(warning("http://192.168.1.20:3000")).toContain("FOGARR_INSECURE_COOKIES");
    expect(warning("http://192.168.1.20:3000", true)).toBeNull();
    expect(warning("https://casa.ejemplo.org")).toBeNull();
    expect(warning("http://localhost:5173")).toBeNull();
    expect(warning("http://127.0.0.1:3000")).toBeNull();
  });
});
