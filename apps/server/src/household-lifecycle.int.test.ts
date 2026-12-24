import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { H, PASSWORD, startHouseholdServer, type HouseholdServer, type Person } from "./household.harness";

describe.skipIf(!integrationDatabaseAvailable())("tipo y propiedad de un hogar (HTTP y PostgreSQL)", () => {
  let server: HouseholdServer;
  let olga: Person;
  let adela: Person;
  let mario: Person;
  let ajeno: Person;
  let id = "";
  const members: Record<string, string> = {};

  const setType = (user: Person, type: string, household = id) => user.send("POST", H(household, "/type"), { type });
  /** Con la contraseña y el límite de intentos a cero: lo suyo tiene su prueba. */
  const transfer = async (user: Person, memberId: string, household = id) => {
    await server.forgetRateLimits();
    return user.send("POST", H(household, "/transfer-ownership"), { memberId, password: PASSWORD });
  };
  const roles = async (household = id) =>
    Object.fromEntries((await integrationDb().selectFrom("core_member").select(["displayName", "role"]).where("householdId", "=", household).execute()).map((row) => [row.displayName, row.role]));

  beforeAll(async () => {
    server = await startHouseholdServer("fogarr_hh_life");
    [olga, adela, mario, ajeno] = [await server.person("Olga"), await server.person("Adela"), await server.person("Mario"), await server.person("Ajeno")];
  });
  afterAll(() => server?.stop());
  beforeEach(async () => {
    id = await server.household(olga, "Piso", "GROUP");
    members["Olga"] = (await server.memberOf(id, olga))?.id ?? "";
    members["Adela"] = await server.join(id, adela, "ADMIN");
    members["Mario"] = await server.join(id, mario, "MEMBER");
    members["Peque"] = await server.join(id, null, "MEMBER");
  });

  it("RF-NUC-26: un grupo pasa a hogar; los módulos de HOME quedan disponibles pero sin activar, y queda anotado", async () => {
    const before = await integrationDb().selectFrom("core_household_module").select(["moduleId", "enabled"]).where("householdId", "=", id).orderBy("moduleId").execute();
    const reply = await setType(olga, "HOME");
    expect(reply.status, reply.text).toBe(200);
    expect(reply.json).toMatchObject({ id, type: "HOME" });
    const modules = reply.json["modules"] as Array<{ id: string; enabled: boolean; allowed: boolean }>;
    for (const moduleId of ["vehicles", "maintenance"]) expect(modules.find((item) => item.id === moduleId)).toMatchObject({ allowed: true, enabled: false });
    expect(await integrationDb().selectFrom("core_household_module").select(["moduleId", "enabled"]).where("householdId", "=", id).orderBy("moduleId").execute()).toEqual(before);
    expect((await olga.send("PUT", H(id, "/modules/vehicles"), { enabled: true })).status).toBeLessThan(500);
    expect(await server.activity(id, "core.household.typeChanged")).toHaveLength(1);
  });

  it("RF-NUC-26: cualquier otro cambio, 409 INVALID_TYPE_CHANGE; archivado, 409; sin ser OWNER, 403, y ajeno, 404", async () => {
    for (const type of ["GROUP", "PERSONAL", "EPHEMERAL"]) {
      const reply = await setType(olga, type);
      expect([reply.status, reply.code], type).toEqual([409, "INVALID_TYPE_CHANGE"]);
    }
    expect((await setType(olga, "HOME", olga.personal)).code).toBe("INVALID_TYPE_CHANGE");
    for (const [user, status] of [[adela, 403], [mario, 403], [ajeno, 404]] as const) expect((await setType(user, "HOME")).status, user.name).toBe(status);
    await olga.send("POST", H(id, "/status"), { status: "ARCHIVED" });
    const archived = await setType(olga, "HOME");
    expect([archived.status, archived.code]).toEqual([409, "HOUSEHOLD_NOT_WRITABLE"]);
    await olga.send("POST", H(id, "/status"), { status: "ACTIVE" });
    // Dos a la vez: una cambia y la otra se encuentra ya un hogar.
    expect((await Promise.all([setType(olga, "HOME"), setType(olga, "HOME")])).map((reply) => reply.status).sort()).toEqual([200, 409]);
    expect((await setType(olga, "GROUP")).code).toBe("INVALID_TYPE_CHANGE");
    expect(await server.activity(id, "core.household.typeChanged")).toHaveLength(1);
  });

  it("RF-NUC-35 (transferir): el destino queda como OWNER y quien cede como ADMIN, con su actividad; los demás no cambian", async () => {
    const reply = await transfer(olga, members["Mario"] ?? "");
    expect(reply.status, reply.text).toBe(200);
    expect(reply.json["member"]).toMatchObject({ id: members["Olga"], role: "ADMIN" });
    expect(await roles()).toEqual({ Olga: "ADMIN", Adela: "ADMIN", Mario: "OWNER", Peque: "MEMBER" });
    expect(await server.activity(id, "core.member.roleChanged")).toHaveLength(2);
    // Ya no manda quien la cedió.
    expect((await transfer(olga, members["Adela"] ?? "")).status).toBe(403);

    // Con dos propietarios, cede solo quien la pasa.
    expect((await mario.send("PATCH", H(id, `/members/${members["Adela"]}`), { role: "OWNER", password: PASSWORD })).status).toBe(200);
    expect((await transfer(mario, members["Olga"] ?? "")).status).toBe(200);
    expect(await roles()).toEqual({ Olga: "OWNER", Adela: "OWNER", Mario: "ADMIN", Peque: "MEMBER" });
    // A quien ya es OWNER: solo deja de serlo quien cede.
    expect((await transfer(adela, members["Olga"] ?? "")).status).toBe(200);
    expect(await roles()).toEqual({ Olga: "OWNER", Adela: "ADMIN", Mario: "ADMIN", Peque: "MEMBER" });
  });

  it("RF-NUC-35 (transferir): no a uno mismo, ni a quien no tiene cuenta, la tiene desactivada, ha salido o es de otro hogar", async () => {
    const other = await server.household(ajeno, "Otra", "GROUP");
    const foreign = (await server.memberOf(other, ajeno))?.id ?? "";
    for (const [memberId, status, code] of [
      [members["Olga"], 409, "POLICY_NOT_ALLOWED"],
      [members["Peque"], 409, "POLICY_NOT_ALLOWED"],
      [foreign, 404, "NOT_FOUND"],
      ["no-existe", 404, "NOT_FOUND"],
    ] as const) {
      const reply = await transfer(olga, memberId ?? "");
      expect([reply.status, reply.code], memberId).toEqual([status, code]);
    }
    await integrationDb().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", mario.id).execute();
    const disabled = await transfer(olga, members["Mario"] ?? "");
    await integrationDb().updateTable("core_user").set({ disabledAt: null }).where("id", "=", mario.id).execute();
    expect([disabled.status, disabled.code]).toEqual([409, "POLICY_NOT_ALLOWED"]);
    await adela.send("DELETE", H(id, `/members/${members["Adela"]}`));
    expect((await transfer(olga, members["Adela"] ?? "")).status).toBe(404);
    const personal = await transfer(olga, members["Mario"] ?? "", olga.personal);
    expect([personal.status, personal.code]).toEqual([409, "POLICY_NOT_ALLOWED"]);
    for (const [user, status] of [[mario, 403], [ajeno, 404]] as const) expect((await transfer(user, members["Mario"] ?? "")).status, user.name).toBe(status);
    expect((await roles())["Olga"]).toBe("OWNER");
  });

  it("RF-NUC-35 (contraseña): sin ella o con otra no se cede nada, los intentos se limitan y a quien no puede ceder ni se le mira", async () => {
    await server.forgetRateLimits();
    const target = members["Mario"] ?? "";
    const send = (user: Person, body: object) => user.send("POST", H(id, "/transfer-ownership"), { memberId: target, ...body });
    expect((await send(adela, { password: "mala-contraseña" })).status).toBe(403);
    expect(await integrationDb().selectFrom("core_rate_limit").select("key").where("key", "like", "identity-confirmation:%").execute()).toEqual([]);
    const missing = await send(olga, {});
    expect([missing.status, missing.code]).toEqual([403, "CONFIRMATION_REQUIRED"]);
    for (let attempt = 0; attempt < 5; attempt += 1) expect((await send(olga, { password: "mala-contraseña" })).code).toBe("PASSWORD_INCORRECT");
    expect((await send(olga, { password: PASSWORD })).status).toBe(429);
    expect(await roles()).toMatchObject({ Olga: "OWNER", Mario: "MEMBER" });
    await server.forgetRateLimits();
    expect((await send(olga, { password: PASSWORD })).status).toBe(200);
  });

  it("RF-NUC-35 (solo SSO): sin contraseña vale haber entrado hace menos de 10 minutos, y no si hace más", async () => {
    const sso = await server.person("Sonia");
    const own = await server.household(sso, "De Sonia", "GROUP");
    const target = await server.join(own, mario, "MEMBER");
    await integrationDb().updateTable("core_account").set({ providerId: "oidc", password: null }).where("userId", "=", sso.id).execute();
    const send = () => sso.send("POST", H(own, "/transfer-ownership"), { memberId: target });
    await integrationDb().updateTable("core_session").set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where("userId", "=", sso.id).execute();
    const old = await send();
    expect([old.status, old.code]).toEqual([403, "CONFIRMATION_REQUIRED"]);
    await integrationDb().updateTable("core_session").set({ createdAt: new Date() }).where("userId", "=", sso.id).execute();
    expect((await send()).status).toBe(200);
  });

  it("RF-NUC-35 (cesiones cruzadas): dos personas que se ceden hogares distintos a la vez terminan las dos", async () => {
    const other = await server.household(mario, "De Mario", "GROUP");
    const back = await server.join(other, olga, "MEMBER");
    const replies = await Promise.all([transfer(olga, members["Mario"] ?? ""), transfer(mario, back, other)]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
  });

  it("RF-NUC-35 (cuenta desactivada): un propietario que no puede entrar no cuenta: el otro no puede irse ni dejar de serlo", async () => {
    await integrationDb().updateTable("core_member").set({ role: "OWNER" }).where("id", "=", members["Mario"] ?? "").execute();
    await integrationDb().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", mario.id).execute();
    try {
      const own = H(id, `/members/${members["Olga"]}`);
      const demoted = await olga.send("PATCH", own, { role: "ADMIN" });
      expect([demoted.status, demoted.code]).toEqual([409, "LAST_OWNER"]);
      const left = await olga.send("DELETE", own);
      expect([left.status, left.code]).toEqual([409, "LAST_OWNER"]);
    } finally {
      await integrationDb().updateTable("core_user").set({ disabledAt: null }).where("id", "=", mario.id).execute();
    }
    expect((await olga.send("DELETE", H(id, `/members/${members["Olga"]}`))).status).toBeLessThan(300);
  });

  it("RF-NUC-35 (Miembros): dar la propiedad, quitársela a otra persona y expulsarla piden la contraseña; lo demás, no", async () => {
    const at = (name: string) => H(id, `/members/${members[name]}`);
    const answers = async (method: string, name: string, body: Record<string, unknown>) => {
      const replies = [await olga.send(method, at(name), body), await olga.send(method, at(name), { ...body, password: "mala-contraseña" }), await olga.send(method, at(name), { ...body, password: PASSWORD })];
      return replies.map((reply) => reply.code ?? reply.status);
    };
    const asked = ["CONFIRMATION_REQUIRED", "PASSWORD_INCORRECT", 200];
    expect(await answers("PATCH", "Mario", { role: "OWNER" })).toEqual(asked);
    expect(await answers("PATCH", "Mario", { role: "MEMBER" })).toEqual(asked);
    await server.forgetRateLimits();
    expect((await olga.send("PATCH", at("Mario"), { role: "OWNER", password: PASSWORD })).status).toBe(200);
    expect(await answers("DELETE", "Mario", {})).toEqual(asked);
    expect(await server.activity(id, "core.member.left")).toHaveLength(1);
    // Ni el nombre de otro propietario, ni los demás roles, ni dejar de serlo uno mismo.
    expect((await olga.send("PATCH", at("Adela"), { role: "OWNER", password: PASSWORD })).status).toBe(200);
    expect((await olga.send("PATCH", at("Adela"), { displayName: "Adela R." })).status).toBe(200);
    expect((await olga.send("PATCH", at("Peque"), { role: "LIMITED" })).status).toBe(200);
    expect((await olga.send("PATCH", at("Olga"), { role: "ADMIN" })).status).toBe(200);
  });

  it("RF-NUC-35 (Miembros): a quien no puede hacerlo no se le pide la contraseña, y no gasta intentos", async () => {
    await server.forgetRateLimits();
    for (const [method, name, body] of [["PATCH", "Mario", { role: "OWNER" }], ["PATCH", "Olga", { role: "MEMBER" }], ["DELETE", "Olga", {}]] as const) {
      expect((await adela.send(method, H(id, `/members/${members[name]}`), { ...body, password: "mala" })).code, `${method} ${name}`).toBe("FORBIDDEN");
    }
    expect(await integrationDb().selectFrom("core_rate_limit").select("key").where("key", "like", "identity-confirmation:%").execute()).toEqual([]);
  });

  it("RF-NUC-35 (bajas cruzadas): dos propietarios que expulsan a la vez a un tercero en dos hogares que comparten terminan los dos", async () => {
    for (let round = 0; round < 6; round += 1) {
      await server.forgetRateLimits();
      const homes = [await server.household(olga, "Uno"), await server.household(olga, "Dos")];
      const targets: string[] = [];
      for (const home of homes) {
        await server.join(home, adela, "OWNER");
        targets.push(await server.join(home, mario, "OWNER"));
      }
      const replies = await Promise.all([olga, adela].map((user, index) => user.send("DELETE", H(homes[index] ?? "", `/members/${targets[index]}`), { password: PASSWORD })));
      expect(replies.map((reply) => reply.status), `ronda ${round}`).toEqual([200, 200]);
    }
  });

  it("RF-NUC-35 (carreras): quien deja de ser propietario mientras se comprueba su contraseña ya no da la propiedad", async () => {
    const held = await holdInTransaction(async (trx) => {
      await trx.selectFrom("core_household").select("id").where("id", "=", id).forUpdate().execute();
      await trx.updateTable("core_member").set({ role: "ADMIN" }).where("id", "=", members["Olga"] ?? "").execute();
    });
    const pending = olga.send("PATCH", H(id, `/members/${members["Mario"]}`), { role: "OWNER", password: PASSWORD });
    await waitForLockWaiters(1);
    await held.release();
    expect((await pending).status).toBe(403);
    expect((await roles())["Mario"]).toBe("MEMBER");
  });

  it("RF-NUC-35 (clave de API): una clave de la propietaria no da la propiedad, ni cediéndola ni cambiando un rol", async () => {
    const key = String((await olga.send("POST", "/api/v1/me/api-keys", { name: "Casa", expiresInDays: 30 })).json["key"]);
    expect(key).toMatch(/^fgr_/);
    const authorization = `Bearer ${key}`;
    const target = members["Mario"] ?? "";
    expect((await server.call("POST", H(id, "/transfer-ownership"), { memberId: target, password: PASSWORD }, { authorization })).status).toBe(403);
    expect((await server.call("PATCH", H(id, `/members/${target}`), { role: "OWNER", password: PASSWORD }, { authorization })).status).toBe(403);
    // Lo demás que podía hacer con los roles, sigue pudiéndolo.
    expect((await server.call("PATCH", H(id, `/members/${target}`), { role: "ADMIN" }, { authorization })).status).toBe(200);
    expect(await roles()).toMatchObject({ Olga: "OWNER", Mario: "ADMIN" });
  });

  it("RF-NUC-35 (carreras): dos transferencias a la vez dejan un solo OWNER, y no se cede a quien se está yendo", async () => {
    const replies = await Promise.all([transfer(olga, members["Adela"] ?? ""), transfer(olga, members["Mario"] ?? "")]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 403]);
    expect(Object.values(await roles()).filter((role) => role === "OWNER")).toHaveLength(1);

    const second = await server.household(olga, "Otro piso", "GROUP");
    const leaving = await server.join(second, mario, "MEMBER");
    const held = await holdInTransaction(async (trx) => {
      await trx.selectFrom("core_household").select("id").where("id", "=", second).forUpdate().execute();
      await trx.updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", leaving).execute();
    });
    const pending = transfer(olga, leaving, second);
    await waitForLockWaiters(1);
    await held.release();
    expect((await pending).status).toBe(404);
    expect((await server.memberOf(second, olga))?.role).toBe("OWNER");
  });
});
