import { describe, expect, it } from "vitest";
import { EnvError, expandFileVariables, getPublicConfig, loadEnv } from "./env";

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

describe("getPublicConfig", () => {
  it("funciona sin las variables obligatorias", () => {
    expect(getPublicConfig({})).toMatchObject({ instanceName: "fogarr", push: "off", ocrEnabled: false });
    expect(getPublicConfig({ FOGARR_INSTANCE_NAME: "Casa", FOGARR_OCR_PROVIDER: "gemini" })).toMatchObject({
      instanceName: "Casa",
      ocrEnabled: true,
    });
  });
});
