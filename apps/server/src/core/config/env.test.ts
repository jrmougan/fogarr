import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspect } from "node:util";
import { deriveSecret, EnvError, envSchema, expandFileVariables, getPublicConfig, insecureUrlWarning, isLocalUrl, loadEnv, oidcAutoRegisterWarning, Secret, setupCodeNotice, setupCodeOf, toAuthEnv, toHermesEnv, toMailEnv, toOcrEnv } from "./env";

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

/** Problemas con los que `loadEnv` rechaza el entorno válido más `extra` (vacío si lo acepta). */
function problemsWith(extra: Record<string, string | undefined>, readFile?: (path: string) => string): string[] {
  try {
    loadEnv({ ...valid, ...extra }, readFile);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(EnvError);
    return (error as EnvError).problems;
  }
}

describe("RF-NUC-01 (mensajes): cada problema va en español, con la variable y lo que vale", () => {
  it("RF-NUC-01 (mensajes): enumerados, números, moneda y zona horaria", () => {
    const cases: Array<[string, string, string]> = [
      ["FOGARR_REGISTRATION", "abierto", "debe ser uno de estos valores: invite, open, closed"],
      ["FOGARR_TRUST_PROXY", "yes", "debe ser uno de estos valores: true, false"],
      ["FOGARR_DEFAULT_LOCALE", "fr", "debe ser uno de estos valores: es, gl, en"],
      ["PORT", "x", "debe ser un número entero entre 1 y 65535"],
      ["PORT", "0.5", "debe ser un número entero entre 1 y 65535"],
      ["PORT", "70000", "debe ser un número entero entre 1 y 65535"],
      ["FOGARR_ACTIVITY_RETENTION_DAYS", "0", "debe ser un número entero, 1 o mayor"],
      ["FOGARR_INSTANCE_NAME", "x".repeat(61), "debe tener 60 caracteres como máximo"],
      ["FOGARR_INSTANCE_NAME", "", "no puede estar vacía"],
      ["FOGARR_DEFAULT_CURRENCY", "EURO", "debe ser el código de una moneda, tres letras mayúsculas, p. ej. EUR"],
      ["FOGARR_DEFAULT_CURRENCY", "eur", "debe ser el código de una moneda, tres letras mayúsculas, p. ej. EUR"],
      ["FOGARR_DEFAULT_TIMEZONE", "Madrid", "debe ser una zona horaria IANA, p. ej. Europe/Madrid"],
      ["FOGARR_DEFAULT_TIMEZONE", "+01:00", "debe ser una zona horaria IANA, p. ej. Europe/Madrid"],
    ];
    for (const [name, value, message] of cases) expect(problemsWith({ [name]: value }), `${name}=${value}`).toEqual([`${name}: ${message}`]);
  });

  it("RF-NUC-01 (mensajes): ninguna variable, con un valor absurdo, responde en inglés", () => {
    for (const name of Object.keys(envSchema.shape)) {
      for (const value of ["", "\u0000?", "-1", "x".repeat(5000)]) {
        for (const problem of problemsWith({ [name]: value })) {
          expect(problem, name).toMatch(/^[A-Z_]+: /);
          expect(problem, name).not.toMatch(/invalid|expected|too (small|big)|received|must be/i);
        }
      }
    }
  });

  it("RF-NUC-01 (mensajes): lista todos los problemas a la vez, también los que dependen de varias variables, y ninguno inventado", () => {
    const problems = problemsWith(
      { FOGARR_URL: "casa", FOGARR_SECRET: undefined, FOGARR_SECRET_FILE: "/no/existe", PORT: "x", FOGARR_OCR_PROVIDER: "gemini", FOGARR_OIDC_ISSUER: "https://id.test", FOGARR_OIDC_CLIENT_ID: "a" },
      () => {
        throw new Error("ENOENT");
      },
    );
    expect(problems.map((problem) => problem.split(":")[0]).sort()).toEqual(["FOGARR_GEMINI_API_KEY", "FOGARR_OIDC_CLIENT_SECRET", "FOGARR_SECRET_FILE", "FOGARR_URL", "PORT"]);
  });

  it("RF-NUC-01 (contraseña que rompe la URL): nombra POSTGRES_PASSWORD y cómo generar otra, sin repetir la contraseña", () => {
    // Las que empiezan por cifras dejan una URL válida que apunta a otro sitio.
    for (const password of ["clave/partida", "clave#partida", "clave?partida", "clave%partida", "clave%", "12/partida", "12#partida", "12?partida", "a@b/partida", "12/a%zz"]) {
      const problems = problemsWith({ DATABASE_URL: `postgresql://fogarr:${password}@db:5432/fogarr` });
      expect(problems, password).toHaveLength(1);
      expect(problems[0], password).toMatch(/^DATABASE_URL: no se puede leer como URL.*POSTGRES_PASSWORD.*openssl rand -hex 24/);
      expect(problems[0], password).not.toMatch(/partida|zz/);
    }
    expect(problemsWith({ DATABASE_URL: "mysql://fogarr:partida@db/fogarr" })).toEqual(["DATABASE_URL: debe empezar por postgresql:// (postgresql://usuario:contraseña@host:5432/bd)"]);
  });

  it("RF-NUC-01 (contraseña que rompe la URL): acepta las URL que sí valen", () => {
    for (const url of [
      "postgresql://fogarr:con%2Fbarra@db:5432/fogarr",
      "postgres://fogarr:a@b:c!$&*()@db/fogarr",
      "postgresql://db/fogarr?user=fogarr&sslmode=require",
      "postgresql:///fogarr?host=/var/run/postgresql",
      "postgresql://fogarr@/fogarr?host=/var/run/postgresql",
      "postgresql://fogarr:clave@[::1]:5432/fogarr",
    ]) {
      expect(problemsWith({ DATABASE_URL: url }), url).toEqual([]);
    }
  });

  it("RF-NUC-01 (dirección pública): http o https, en la raíz; la barra final se admite", () => {
    for (const url of ["casa.midominio.test", "localhost:3000", "ftp://casa.midominio.test", "https://"]) expect(problemsWith({ FOGARR_URL: url }).join(), url).toMatch(/^FOGARR_URL: debe ser la URL pública.*empieza por https:\/\/ o http:\/\//);
    for (const url of ["https://midominio.test/fogarr", "https://midominio.test/?a=1", "https://midominio.test/?", "https://midominio.test#x"]) {
      expect(problemsWith({ FOGARR_URL: url }).join(), url).toMatch(/^FOGARR_URL: no puede llevar ruta, consulta ni fragmento/);
    }
    const credentials = problemsWith({ FOGARR_URL: "https://ana:secreta@midominio.test" }).join();
    expect(credentials).toContain("no puede llevar usuario ni contraseña");
    expect(credentials).not.toContain("secreta");
    for (const url of ["https://midominio.test", "https://midominio.test/", " https://MiDominio.test/ "]) {
      expect(toAuthEnv(loadEnv({ ...valid, FOGARR_URL: url })), url).toMatchObject({ publicUrl: "https://midominio.test", publicOrigin: "https://midominio.test" });
    }
  });
});

describe("RF-NUC-03: FOGARR_SETUP_TOKEN", () => {
  const CODE = "codigo-de-instalacion-1234";

  it("RF-NUC-03: es opcional; vacía cuenta como no definida y se recortan los espacios", () => {
    for (const value of [undefined, "", "   "]) expect(loadEnv({ ...valid, FOGARR_SETUP_TOKEN: value }).FOGARR_SETUP_TOKEN).toBeUndefined();
    expect(loadEnv({ ...valid, FOGARR_SETUP_TOKEN: `  ${CODE} ` }).FOGARR_SETUP_TOKEN?.reveal()).toBe(CODE);
  });

  it("RF-NUC-03: de 16 a 256 caracteres y no de ejemplo, sin repetir el valor en el mensaje", () => {
    for (const value of ["corto-123456789", "x".repeat(257)]) {
      expect(problemsWith({ FOGARR_SETUP_TOKEN: value })).toEqual(["FOGARR_SETUP_TOKEN: debe tener entre 16 y 256 caracteres (openssl rand -hex 16)"]);
    }
    expect(problemsWith({ FOGARR_SETUP_TOKEN: "CAMBIA-ESTO-por-otro" })).toEqual(["FOGARR_SETUP_TOKEN: es un valor de ejemplo: genera uno con `openssl rand -hex 16`"]);
    for (const length of [16, 256]) expect(problemsWith({ FOGARR_SETUP_TOKEN: "x".repeat(length) })).toEqual([]);
  });

  it("RF-NUC-03: admite _FILE; un fichero vacío no arranca, porque dejaría el asistente abierto", () => {
    expect(loadEnv({ ...valid, FOGARR_SETUP_TOKEN_FILE: "/run/secrets/setup" }, () => `${CODE}\n`).FOGARR_SETUP_TOKEN?.reveal()).toBe(CODE);
    expect(problemsWith({ FOGARR_SETUP_TOKEN_FILE: "/run/secrets/setup" }, () => "\n").join()).toMatch(/^FOGARR_SETUP_TOKEN_FILE: el fichero está vacío/);
  });

  it("RF-NUC-03: el código no sale al serializar ni al inspeccionar el entorno", () => {
    const env = loadEnv({ ...valid, FOGARR_SETUP_TOKEN: CODE });
    expect(JSON.stringify(env) + inspect(env, { depth: 5 })).not.toContain(CODE);
  });

  it.each([
    "http://localhost:3000",
    "http://127.0.0.1",
    "http://0x7f.1",
    "http://10.0.0.4",
    "http://172.16.0.1",
    "http://172.31.255.1",
    "http://192.168.1.20:3000",
    "https://192.168.1.20",
    "http://169.254.3.4",
    "http://[::1]:3000",
    "http://[fd12:3456::1]",
    "http://[fe80::1]",
    "http://nas:3000",
    "http://NAS.local",
    "http://nas.lan.",
    "https://casa.home.arpa",
  ])("RF-NUC-03: %s es local y no pide código", (url) => {
    expect(isLocalUrl(url)).toBe(true);
    expect(setupCodeOf(loadEnv({ ...valid, FOGARR_URL: url }))).toBeNull();
  });

  it.each([
    "https://casa.midominio.org",
    "http://casa.midominio.org",
    "http://203.0.113.7:3000",
    "http://172.32.0.1",
    "http://172.15.0.1",
    "http://192.169.1.1",
    "http://11.0.0.1",
    // Tailscale en un VPS: el puerto queda abierto también en su dirección pública.
    "http://100.100.1.2:3000",
    "http://vps.tailnet.ts.net",
    "http://[2001:db8::1]:3000",
    "http://[::ffff:192.168.1.1]",
    "http://192.168.1.1.nip.io",
    "http://localhost.midominio.org",
  ])("RF-NUC-03: %s no es local: sin la variable, el servidor pone un código", (url) => {
    expect(isLocalUrl(url)).toBe(false);
    const code = setupCodeOf(loadEnv({ ...valid, FOGARR_URL: url }));
    expect(code?.generated).toBe(true);
    expect(code?.secret.reveal()).toMatch(/^[0-9a-hjkmnp-tv-z]{4}(-[0-9a-hjkmnp-tv-z]{4}){3}$/);
  });

  it("RF-NUC-03: el código generado es el mismo en cada arranque, cambia con FOGARR_SECRET y no lo contiene", () => {
    const publicUrl = { ...valid, FOGARR_URL: "https://casa.midominio.org" };
    const codeWith = (secret: string) => setupCodeOf(loadEnv({ ...publicUrl, FOGARR_SECRET: secret }))?.secret.reveal();
    expect(codeWith("a".repeat(40))).toBe(codeWith("a".repeat(40)));
    expect(codeWith("a".repeat(40))).not.toBe(codeWith("b".repeat(40)));
    expect(inspect(setupCodeOf(loadEnv(publicUrl)), { depth: 5 })).toContain("[secreto]");
  });

  it("RF-NUC-03: FOGARR_SETUP_TOKEN manda sobre el generado, también con una dirección local", () => {
    for (const url of ["https://casa.midominio.org", "http://192.168.1.20:3000"]) {
      const code = setupCodeOf(loadEnv({ ...valid, FOGARR_URL: url, FOGARR_SETUP_TOKEN: CODE }));
      expect([code?.generated, code?.secret.reveal()]).toEqual([false, CODE]);
    }
  });

  it("RF-NUC-03: el registro enseña el código generado, con lo que busca la orden de la guía, y nunca el de la variable", () => {
    const env = loadEnv({ ...valid, FOGARR_URL: "https://casa.midominio.org" });
    const generated = setupCodeOf(env);
    if (!generated) throw new Error("falta el código");
    expect(setupCodeNotice(env, generated)).toContain(`Código de instalación: ${generated.secret.reveal()} `);
    expect(setupCodeNotice(env, generated)).toContain("https://casa.midominio.org/setup");
    const own = setupCodeNotice(env, { secret: new Secret(CODE), generated: false });
    expect(own).toContain("Código de instalación: es el valor de FOGARR_SETUP_TOKEN");
    expect(own).not.toContain(CODE);
  });
});

describe("getPublicConfig", () => {
  it("funciona sin las variables obligatorias", () => {
    expect(getPublicConfig({})).toMatchObject({ instanceName: "fogarr", push: "expo", ocrEnabled: false });
    // RF-NUC-91: `FOGARR_PUSH=off` se anuncia tal cual.
    expect(getPublicConfig({ FOGARR_PUSH: "off" })).toMatchObject({ push: "off" });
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
    expect(auth).not.toBe(deriveSecret(base.FOGARR_SECRET, "settings"));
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

  it("avisa de una URL http sin FOGARR_INSECURE_COOKIES; en la propia máquina, solo por Safari", () => {
    const warning = (FOGARR_URL: string, FOGARR_INSECURE_COOKIES = false) => insecureUrlWarning({ FOGARR_URL, FOGARR_INSECURE_COOKIES });
    expect(warning("http://192.168.1.20:3000")).toContain("FOGARR_INSECURE_COOKIES=true");
    expect(warning("http://192.168.1.20:3000")).not.toContain("Safari");
    expect(warning("http://192.168.1.20:3000", true)).toBeNull();
    expect(warning("https://casa.ejemplo.org")).toBeNull();
    // Safari y el simulador de iOS descartan la cookie Secure también en localhost.
    for (const url of ["http://localhost:5173", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
      expect(warning(url)).toMatch(/Safari.*simulador de iOS.*FOGARR_INSECURE_COOKIES=true/);
      expect(warning(url, true)).toBeNull();
    }
  });
});

describe("lectura de tickets (OCR): docs/spec/02-gastos.md, RF-GAS-22 y RF-GAS-31", () => {
  const GEMINI_KEY = "clave-gemini-0123456789-secreta";
  const ROUTER_KEY = "clave-openrouter-9876543210-secreta";
  const problemsOf = (extra: Record<string, string>): string[] => {
    try {
      loadEnv({ ...valid, ...extra });
    } catch (error) {
      return (error as EnvError).problems;
    }
    return [];
  };

  it("RF-GAS-31: por defecto está desactivado (`none`) y el servidor arranca sin ninguna clave", () => {
    expect(toOcrEnv(loadEnv(valid))).toMatchObject({ providers: [], imageFormat: null, timeoutMs: 30_000, userLimit: { limit: 10, windowMs: 300_000 }, householdLimit: { limit: 100, windowMs: 86_400_000 } });
    expect(toOcrEnv(loadEnv({ ...valid, FOGARR_OCR_PROVIDER: " None " })).providers).toEqual([]);
    expect(getPublicConfig({ FOGARR_OCR_PROVIDER: "none" }).ocrEnabled).toBe(false);
    expect(getPublicConfig({ FOGARR_OCR_PROVIDER: "" }).ocrEnabled).toBe(false);
  });

  it("RF-GAS-22: la lista es ordenada y cada proveedor lleva su modelo por defecto", () => {
    const ocr = toOcrEnv(loadEnv({ ...valid, FOGARR_OCR_PROVIDER: "openrouter, gemini", FOGARR_GEMINI_API_KEY: GEMINI_KEY, FOGARR_OPENROUTER_API_KEY: ROUTER_KEY }));
    expect(ocr.providers.map((provider) => [provider.id, provider.model])).toEqual([
      ["openrouter", "xiaomi/mimo-v2.6-flash"],
      ["gemini", "gemini-flash-latest"],
    ]);
    const local = toOcrEnv(loadEnv({ ...valid, FOGARR_OCR_PROVIDER: "openai-compatible", FOGARR_OCR_BASE_URL: "http://ollama:11434/v1/", FOGARR_OCR_MODEL: "llava:13b", FOGARR_OCR_IMAGE_FORMAT: "webp" }));
    expect(local.providers).toEqual([{ id: "openai-compatible", baseUrl: "http://ollama:11434/v1", apiKey: null, model: "llava:13b" }]);
    expect(local.imageFormat).toBe("webp");
  });

  it("RF-GAS-22: un proveedor listado sin su configuración no arranca, y el mensaje nombra la variable", () => {
    expect(problemsOf({ FOGARR_OCR_PROVIDER: "gemini" }).join()).toContain("FOGARR_GEMINI_API_KEY");
    expect(problemsOf({ FOGARR_OCR_PROVIDER: "gemini,openrouter", FOGARR_GEMINI_API_KEY: GEMINI_KEY }).join()).toContain("FOGARR_OPENROUTER_API_KEY");
    const local = problemsOf({ FOGARR_OCR_PROVIDER: "openai-compatible" }).join();
    expect(local).toContain("FOGARR_OCR_BASE_URL");
    expect(local).toContain("FOGARR_OCR_MODEL");
    // Una clave en blanco es una clave que falta.
    expect(problemsOf({ FOGARR_OCR_PROVIDER: "gemini", FOGARR_GEMINI_API_KEY: "   " }).join()).toContain("FOGARR_GEMINI_API_KEY");
  });

  it("RF-GAS-22: rechaza proveedores desconocidos, repetidos o `none` mezclado", () => {
    for (const value of ["chatgpt", "gemini,gemini", "none,gemini", "gemini;openrouter"]) {
      expect(problemsOf({ FOGARR_OCR_PROVIDER: value, FOGARR_GEMINI_API_KEY: GEMINI_KEY }).join(), value).toContain("FOGARR_OCR_PROVIDER");
    }
  });

  it("RF-GAS-22: la URL base del proveedor compatible es http(s), sin credenciales, consulta ni fragmento", () => {
    const base = { FOGARR_OCR_PROVIDER: "openai-compatible", FOGARR_OCR_MODEL: "m" };
    for (const url of ["ftp://ollama/v1", "file:///etc/passwd", "ollama:11434", "http://usuario:secreto@ollama/v1", "http://ollama/v1?key=abc", "http://ollama/v1#x", "javascript:alert(1)"]) {
      const problems = problemsOf({ ...base, FOGARR_OCR_BASE_URL: url }).join("\n");
      expect(problems, url).toContain("FOGARR_OCR_BASE_URL");
      // El mensaje no repite el valor (podría llevar una credencial).
      expect(problems, url).not.toContain("secreto");
      expect(problems, url).not.toContain("abc");
    }
    expect(problemsOf({ ...base, FOGARR_OCR_BASE_URL: "https://ia.midominio.test/v1" })).toEqual([]);
  });

  it("RF-GAS-22: el nombre de modelo no puede cambiar la ruta de la petición", () => {
    for (const model of ["../../v1/otra", "gemini?key=x", "gemini flash", "a#b", "a\\b"]) {
      expect(problemsOf({ FOGARR_OCR_PROVIDER: "gemini", FOGARR_GEMINI_API_KEY: GEMINI_KEY, FOGARR_GEMINI_MODEL: model }).join(), model).toContain("FOGARR_GEMINI_MODEL");
    }
  });

  it("RF-GAS-22 (CA3) y RF-GAS-29: tiempo máximo y límites configurables y validados", () => {
    const ocr = toOcrEnv(loadEnv({ ...valid, FOGARR_OCR_TIMEOUT_MS: "5000", FOGARR_OCR_USER_LIMIT: "3/30s", FOGARR_OCR_HOUSEHOLD_LIMIT: "50/2d" }));
    expect(ocr).toMatchObject({ timeoutMs: 5000, userLimit: { limit: 3, windowMs: 30_000 }, householdLimit: { limit: 50, windowMs: 172_800_000 } });
    expect(problemsOf({ FOGARR_OCR_TIMEOUT_MS: "999" }).join()).toContain("FOGARR_OCR_TIMEOUT_MS");
    expect(problemsOf({ FOGARR_OCR_TIMEOUT_MS: "60000" }).join()).toContain("FOGARR_OCR_TIMEOUT_MS");
    for (const value of ["10", "0/5m", "10/0m", "10/5w", "diez/5m", "-1/5m"]) expect(problemsOf({ FOGARR_OCR_USER_LIMIT: value }).join(), value).toContain("FOGARR_OCR_USER_LIMIT");
    expect(problemsOf({ FOGARR_OCR_HOUSEHOLD_LIMIT: "muchas" }).join()).toContain("FOGARR_OCR_HOUSEHOLD_LIMIT");
    expect(problemsOf({ FOGARR_OCR_IMAGE_FORMAT: "png" }).join()).toContain("FOGARR_OCR_IMAGE_FORMAT");
  });

  it("RF-GAS-22: las claves no salen al convertir la configuración a texto, a JSON ni al inspeccionarla, ni en la configuración pública", () => {
    const env = loadEnv({ ...valid, FOGARR_OCR_PROVIDER: "gemini,openrouter,openai-compatible", FOGARR_GEMINI_API_KEY: GEMINI_KEY, FOGARR_OPENROUTER_API_KEY: ROUTER_KEY, FOGARR_OCR_BASE_URL: "http://ollama:11434/v1", FOGARR_OCR_MODEL: "m", FOGARR_OCR_API_KEY: "clave-local-555" });
    const ocr = toOcrEnv(env);
    const rendered = [JSON.stringify(ocr), inspect(ocr, { depth: 10 }), String(ocr.providers[0] && "apiKey" in ocr.providers[0] ? ocr.providers[0].apiKey : ""), `${new Secret(GEMINI_KEY)}`, JSON.stringify(getPublicConfig({ ...valid, FOGARR_OCR_PROVIDER: "gemini", FOGARR_GEMINI_API_KEY: GEMINI_KEY }))].join("\n");
    for (const secret of [GEMINI_KEY, ROUTER_KEY, "clave-local-555"]) expect(rendered).not.toContain(secret);
    expect(rendered).toContain("[secreto]");
    // Solo `reveal()` da el valor.
    const first = ocr.providers[0];
    expect(first?.id === "gemini" && first.apiKey.reveal()).toBe(GEMINI_KEY);
  });

  it("las claves admiten la variante _FILE de los secretos de Docker", () => {
    const expanded = expandFileVariables({ FOGARR_GEMINI_API_KEY_FILE: join(import.meta.dirname, "env.ts") });
    expect(typeof expanded["FOGARR_GEMINI_API_KEY"]).toBe("string");
  });
});

describe("SSO por OIDC (FOGARR_OIDC_*)", () => {
  const OIDC = { FOGARR_OIDC_ISSUER: "https://id.midominio.test/", FOGARR_OIDC_CLIENT_ID: "fogarr", FOGARR_OIDC_CLIENT_SECRET: "clave-de-cliente" };
  const problemsOf = (extra: Record<string, string>): string => {
    try {
      loadEnv({ ...valid, ...extra });
      return "";
    } catch (error) {
      return (error as EnvError).problems.join("\n");
    }
  };

  it("RF-NUC-16 (configuración): las tres variables o ninguna; vacías cuentan como ausentes", () => {
    expect(toAuthEnv(loadEnv(valid)).oidc).toBeNull();
    expect(toAuthEnv(loadEnv({ ...valid, FOGARR_OIDC_ISSUER: "", FOGARR_OIDC_CLIENT_ID: "", FOGARR_OIDC_CLIENT_SECRET: "" })).oidc).toBeNull();
    for (const missing of Object.keys(OIDC)) {
      const problems = problemsOf({ ...OIDC, [missing]: "" });
      expect(problems).toContain(`${missing}: falta`);
      expect(problems).not.toContain("clave-de-cliente");
    }
    expect(problemsOf({ FOGARR_OIDC_AUTO_REGISTER: "true" })).toContain("FOGARR_OIDC_AUTO_REGISTER");
  });

  it("RF-NUC-16 (configuración): el emisor se conserva tal cual y el secreto no se serializa", () => {
    const oidc = toAuthEnv(loadEnv({ ...valid, ...OIDC })).oidc;
    expect(oidc).toMatchObject({ issuer: "https://id.midominio.test/", clientId: "fogarr", autoRegister: false });
    expect(oidc?.clientSecret.reveal()).toBe("clave-de-cliente");
    expect(JSON.stringify(oidc) + inspect(oidc, { depth: 5 })).not.toContain("clave-de-cliente");
  });

  it("RF-NUC-16 (configuración): el emisor es https, salvo en esta máquina o con FOGARR_INSECURE_COOKIES", () => {
    expect(problemsOf({ ...OIDC, FOGARR_OIDC_ISSUER: "http://192.168.1.20:9000" })).toContain("https://");
    expect(problemsOf({ ...OIDC, FOGARR_OIDC_ISSUER: "http://192.168.1.20:9000", FOGARR_INSECURE_COOKIES: "true" })).toBe("");
    for (const issuer of ["http://localhost:9000", "http://127.0.0.1:9000"]) expect(problemsOf({ ...OIDC, FOGARR_OIDC_ISSUER: issuer })).toBe("");
    for (const issuer of ["id.midominio.test", "ftp://id.test", "https://u:p@id.test", "https://id.test/?a=1", "https://id.test/#x"]) {
      expect(problemsOf({ ...OIDC, FOGARR_OIDC_ISSUER: issuer }), issuer).toContain("FOGARR_OIDC_ISSUER");
    }
  });

  it("RF-NUC-16 (configuración): el secreto del cliente admite _FILE, no las dos formas a la vez", () => {
    const { FOGARR_OIDC_CLIENT_SECRET: _secret, ...rest } = OIDC;
    const env = loadEnv({ ...valid, ...rest, FOGARR_OIDC_CLIENT_SECRET_FILE: "/run/secrets/oidc" }, () => "del-fichero\n");
    expect(toAuthEnv(env).oidc?.clientSecret.reveal()).toBe("del-fichero");
    expect(() => loadEnv({ ...valid, ...OIDC, FOGARR_OIDC_CLIENT_SECRET_FILE: "/run/secrets/oidc" }, () => "x")).toThrow(EnvError);
  });

  it("RF-NUC-10 (alta por SSO): FOGARR_OIDC_AUTO_REGISTER solo vale con el registro abierto, y se avisa", () => {
    for (const policy of ["open", "invite", "closed"]) {
      const env = loadEnv({ ...valid, ...OIDC, FOGARR_OIDC_AUTO_REGISTER: "true", FOGARR_REGISTRATION: policy });
      expect(toAuthEnv(env).oidc?.autoRegister, policy).toBe(policy === "open");
      expect(oidcAutoRegisterWarning(env) === null, policy).toBe(policy === "open");
    }
  });
});

describe("correo", () => {
  const FROM = "fogarr <fogarr@midominio.test>";
  const mailOf = (extra: Record<string, string>) => toMailEnv(loadEnv({ ...valid, FOGARR_MAIL_FROM: FROM, ...extra }));
  const problemsOf = (extra: Record<string, string>): string => {
    try {
      loadEnv({ ...valid, ...extra });
    } catch (error) {
      return (error as EnvError).problems.join("\n");
    }
    return "";
  };

  it("RF-NUC-178: Hermes lleva dirección y secreto, o nada; la dirección es solo el anfitrión y el secreto no se enseña", () => {
    const SECRET = "0123456789abcdef0123456789abcdef";
    expect(toHermesEnv(loadEnv(valid))).toBeNull();
    const hermes = toHermesEnv(loadEnv({ ...valid, FOGARR_HERMES_URL: "http://hermes.test:8644/", FOGARR_HERMES_SECRET: SECRET }));
    expect(hermes?.url).toBe("http://hermes.test:8644");
    expect(hermes?.secret.reveal()).toBe(SECRET);
    expect(JSON.stringify(hermes)).not.toContain(SECRET);
    expect(problemsOf({ FOGARR_HERMES_URL: "http://hermes.test:8644" })).toContain("FOGARR_HERMES_SECRET: falta");
    expect(problemsOf({ FOGARR_HERMES_SECRET: SECRET })).toContain("FOGARR_HERMES_URL: falta");
    expect(problemsOf({ FOGARR_HERMES_URL: "http://hermes.test:8644", FOGARR_HERMES_SECRET: "corto" })).toContain("32 caracteres");
    for (const url of ["hermes.test:8644", "http://hermes.test/webhooks/x", "http://ana:clave@hermes.test", "http://hermes.test/?a=1", "ftp://hermes.test"]) {
      expect(problemsOf({ FOGARR_HERMES_URL: url, FOGARR_HERMES_SECRET: SECRET }), url).toContain("FOGARR_HERMES_URL");
    }
  });

  it("RF-NUC-92: sin FOGARR_SMTP_URL no hay correo, y no falta nada", () => {
    const env = loadEnv(valid);
    expect(toMailEnv(env)).toBeNull();
    expect(getPublicConfig(valid).mailEnabled).toBe(false);
  });

  it("RF-NUC-92: exige TLS salvo que se diga lo contrario", () => {
    expect(mailOf({ FOGARR_SMTP_URL: "smtp://ana:c%40la%2Fve@smtp.midominio.test" })).toMatchObject({ host: "smtp.midominio.test", port: 587, tls: "starttls", from: { name: "fogarr", address: "fogarr@midominio.test" } });
    expect(mailOf({ FOGARR_SMTP_URL: "smtp://ana:c%40la%2Fve@smtp.midominio.test" })?.auth?.password.reveal()).toBe("c@la/ve");
    expect(mailOf({ FOGARR_SMTP_URL: "smtps://smtp.midominio.test" })).toMatchObject({ port: 465, tls: "implicit", auth: null });
    expect(mailOf({ FOGARR_SMTP_URL: "smtp://[::1]:25", FOGARR_SMTP_TLS: "off" })).toMatchObject({ host: "::1", port: 25, tls: "off" });
    expect(problemsOf({ FOGARR_MAIL_FROM: FROM, FOGARR_SMTP_URL: "smtps://smtp.midominio.test", FOGARR_SMTP_TLS: "off" })).toContain("FOGARR_SMTP_TLS");
  });

  it("RF-NUC-92: una configuración a medias o con opciones ocultas no arranca, y el error no lleva la clave", () => {
    expect(problemsOf({ FOGARR_SMTP_URL: "smtp://ana:supersecreta@smtp.midominio.test" })).toContain("FOGARR_MAIL_FROM: falta");
    const bad = [
      "http://ana:supersecreta@smtp.midominio.test",
      "smtp://ana:supersecreta@smtp.midominio.test/?tls.rejectUnauthorized=false",
      "smtp://ana:supersecreta@smtp.midominio.test#x",
      "smtp://ana:supersecreta/x@smtp.midominio.test",
      "smtp://ana:supersecreta%0d%0a@smtp.midominio.test",
      "smtp://supersecreta@smtp.midominio.test",
    ];
    for (const url of bad) {
      const problems = problemsOf({ FOGARR_MAIL_FROM: FROM, FOGARR_SMTP_URL: url });
      expect(problems, url).toContain("FOGARR_SMTP_URL");
      expect(problems).not.toContain("supersecreta");
    }
    for (const from of ["fogarr", "a@b.test, c@d.test", "x <a@b.test>\r\nBcc: c@d.test", 'x" <a@b.test>']) {
      expect(problemsOf({ FOGARR_MAIL_FROM: from }), from).toContain("FOGARR_MAIL_FROM");
    }
  });

  it("RF-NUC-92: la dirección del servidor de correo es un secreto", () => {
    const env = loadEnv({ ...valid, FOGARR_MAIL_FROM: FROM, FOGARR_SMTP_URL: "smtp://ana:supersecreta@smtp.midominio.test" });
    for (const text of [inspect(env), JSON.stringify(env), inspect(toMailEnv(env), { depth: 9 })]) expect(text).not.toContain("supersecreta");
  });
});
