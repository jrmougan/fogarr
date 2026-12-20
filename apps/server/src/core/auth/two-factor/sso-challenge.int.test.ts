import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv, toAuthEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createAuth } from "../auth";
import { createTwoFactorCrypto } from "./crypto";
import { totpCodeAt, totpStepAt } from "./totp";

// El segundo factor a la vuelta del SSO, sin proveedor: la ruta `/callback/:id` de Better Auth se
// sustituye por una que abre la sesión y redirige igual que la de verdad. `:id` es el usuario.

const ORIGIN = "https://fogarr.test";
const SESSION = "__Secure-fogarr_session";

const fakeCallback = (options: { broken: boolean }): BetterAuthPlugin => ({
  id: "fake-callback",
  endpoints: {
    callbackOAuth: createAuthEndpoint("/callback/:id", { method: "GET" }, async (ctx) => {
      const userId = String(ctx.params.id);
      const user = await ctx.context.internalAdapter.findUserById(userId);
      const session = await ctx.context.internalAdapter.createSession(userId);
      if (!user || !session) throw new Error("preparación incorrecta");
      await setSessionCookie(ctx, { session, user });
      if (options.broken) {
        ctx.context.internalAdapter.createVerificationValue = () => Promise.reject(new Error("base de datos caída"));
      }
      throw ctx.redirect(`${ORIGIN}/h/casa?x=1`);
    }),
  },
});

describe.skipIf(!integrationDatabaseAvailable())("segundo factor tras el SSO (PostgreSQL)", () => {
  let database: FreshDatabase;
  const env = () => toAuthEnv(loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789" }));
  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_2fa_sso");
  });
  afterAll(() => database?.drop());

  async function createUser(twoFactorEnabled: boolean) {
    const id = createId();
    const crypto = createTwoFactorCrypto(env());
    const { secret } = crypto.newSecret("x");
    await integrationDb().insertInto("core_user").values({ id, name: "Ana", email: `${id}@sso.test`, twoFactorEnabled }).execute();
    if (twoFactorEnabled) {
      await integrationDb()
        .insertInto("core_two_factor")
        .values({ id: createId(), userId: id, verified: true, secret: await crypto.encryptSecret(secret), backupCodes: crypto.newRecoveryCodes(id).stored })
        .execute();
    }
    return { id, secret };
  }
  const build = (broken = false) => createAuth(env(), { plugins: [fakeCallback({ broken })] });
  const callback = (auth: ReturnType<typeof build>, userId: string) => auth.handler(new Request(`${ORIGIN}/api/auth/callback/${userId}`));
  const sessions = (userId: string) => integrationDb().selectFrom("core_session").select("id").where("userId", "=", userId).execute();

  it("RF-NUC-15 (SSO): con segundo factor, la vuelta del proveedor no deja sesión sino el mismo reto que la contraseña, y el código la abre", async () => {
    const ana = await createUser(true);
    const auth = build();
    const response = await callback(auth, ana.id);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/login?twoFactor=1&redirect=%2Fh%2Fcasa%3Fx%3D1`);
    expect(await sessions(ana.id)).toEqual([]);
    const cookies = response.headers.getSetCookie();
    // La única cookie de sesión de la respuesta es la que la borra.
    const session = cookies.filter((cookie) => cookie.startsWith(`${SESSION}=`));
    expect(session).toHaveLength(1);
    expect(session[0]).toMatch(/^[^=]+=;.*Max-Age=0/i);
    const challenge = cookies.find((cookie) => cookie.includes("two_factor="));
    expect(challenge).toMatch(/Max-Age=600/i);
    expect(challenge).toMatch(/HttpOnly/i);

    const verified = await auth.handler(
      new Request(`${ORIGIN}/api/auth/two-factor/verify-totp`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie: String(challenge).split(";")[0] as string },
        body: JSON.stringify({ code: totpCodeAt(ana.secret, totpStepAt(new Date())) }),
      }),
    );
    expect(verified.status, await verified.clone().text()).toBe(200);
    expect(await sessions(ana.id)).toHaveLength(1);
  });

  it("RF-NUC-15 (SSO): sin segundo factor la vuelta del proveedor no cambia", async () => {
    const luis = await createUser(false);
    const response = await callback(build(), luis.id);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/h/casa?x=1`);
    expect(response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${SESSION}=`))).toMatch(/Max-Age=2592000/i);
    expect(await sessions(luis.id)).toHaveLength(1);
  });

  it("RF-NUC-15 (SSO, en cerrado): si el reto no se puede crear, no queda sesión ni se entrega ninguna cookie", async () => {
    const ana = await createUser(true);
    const response = await callback(build(true), ana.id).catch(() => null);
    if (response) {
      expect(response.status).toBe(500);
      expect(response.headers.getSetCookie().filter((cookie) => !/Max-Age=0/i.test(cookie))).toEqual([]);
    }
    expect(await sessions(ana.id)).toEqual([]);
  });
});
