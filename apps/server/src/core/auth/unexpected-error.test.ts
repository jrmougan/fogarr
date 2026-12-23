import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuth } from "./auth";

// La base de datos falla con un dato dentro del error: qué hace el Better Auth REAL con él.
const failure = vi.hoisted(() => new Error("sin conexión: ana@casa.test"));
vi.mock("@/core/db/root", () => {
  const fail = async () => {
    throw failure;
  };
  return { getPool: () => ({ connect: fail, query: fail }), getRootDb: () => ({}) };
});

const auth = createAuth({ publicUrl: "http://fogarr.test", publicOrigin: "http://fogarr.test", secret: "x".repeat(40), recoveryCodeKey: "r", secureCookies: false } as never);
const signIn = (body: string) =>
  auth.handler(new Request("http://fogarr.test/api/auth/sign-in/email", { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://fogarr.test" }, body }));

describe("Better Auth ante un error inesperado", () => {
  afterEach(() => vi.restoreAllMocks());

  it("RNF-NUC-11: lo lanza, para que lo registre saneado `@/core/http`, y no escribe nada en la consola", async () => {
    const written = (["error", "warn", "log"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    await expect(signIn(JSON.stringify({ email: "ana@casa.test", password: "contraseña-larga" }))).rejects.toBe(failure);
    for (const spy of written) expect(spy).not.toHaveBeenCalled();
  });

  it("RNF-NUC-11: sus rechazos normales siguen siendo respuestas 4xx", async () => {
    expect((await signIn(JSON.stringify({ email: 7 }))).status).toBe(400);
  });
});
