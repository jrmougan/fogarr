import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { integrationDatabaseAvailable, integrationDb, seedReplicated } from "@/core/testing/integration";
import { H, PASSWORD, startHouseholdServer, type HouseholdServer, type Person, type Reply } from "./household.harness";

// RF-NUC-33: dar cuenta a un miembro que no la tenía. Quien canjea hereda la ficha y su historial, así
// que lo que se prueba es, sobre todo, quién NO puede.

describe.skipIf(!integrationDatabaseAvailable())("vincular una cuenta a un miembro sin cuenta (HTTP y PostgreSQL)", () => {
  let server: HouseholdServer;
  let olga: Person;
  let adela: Person;
  let mario: Person;
  let ajeno: Person;
  let id = "";
  let peque = "";

  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const invite = (user: Person, claimMemberId: string, extra: Record<string, unknown> = {}, household = id) => user.send("POST", H(household, "/invites"), { expiresAt: inDays(7), claimMemberId, ...extra });
  const claim = (user: Person, token: string) => user.send("POST", "/api/v1/invites/claim", { token });
  const preview = (token: string, user?: Person) => (user ? user.send("POST", "/api/v1/invites/preview", { token }) : server.call("POST", "/api/v1/invites/preview", { token }));
  const listed = async () => (await olga.send("GET", H(id, "/invites"))).json["items"] as Array<Record<string, unknown>>;
  const inviteRow = (inviteId: string) => integrationDb().selectFrom("core_household_invite").selectAll().where("id", "=", inviteId).executeTakeFirstOrThrow();
  async function linkFor(memberId = peque): Promise<{ id: string; token: string }> {
    const reply = await invite(olga, memberId);
    expect(reply.status, reply.text).toBe(201);
    return { id: String(reply.json["id"]), token: String(reply.json["token"]) };
  }
  const outcome = (reply: Reply) => [reply.status, reply.code];

  beforeAll(async () => {
    server = await startHouseholdServer("fogarr_claim", { FOGARR_MAX_MEMBERS: "4" });
    [olga, adela, mario] = [await server.person("Olga"), await server.person("Adela"), await server.person("Mario")];
  });
  afterAll(() => server?.stop());
  beforeEach(async () => {
    ajeno = await server.person("Ajeno");
    id = await server.household(olga, "Casa");
    await server.join(id, adela, "ADMIN");
    await server.join(id, mario, "MEMBER");
    const created = await olga.send("POST", H(id, "/members"), { displayName: "Peque", role: "LIMITED" });
    expect(created.status, created.text).toBe(201);
    peque = String(created.json["id"]);
    // El hogar está LLENO (4 de 4): ocupar una ficha no pide plaza.
  });

  it("RF-NUC-33: quien canjea ocupa la ficha tal como está —id, nombre, rol, alta y asignaciones—, con el hogar lleno, y se avisa a OWNER y ADMIN", async () => {
    const before = await server.member(peque);
    const reminder = createId();
    await integrationDb().insertInto("core_reminder").values({ id: reminder, householdId: id, title: "Deberes", kind: "core.manual", dueDate: "2030-01-05" }).execute();
    await integrationDb().insertInto("core_reminder_assignee").values({ householdId: id, reminderId: reminder, memberId: peque }).execute();
    const made = await linkFor();

    expect((await preview(made.token)).json).toEqual({ status: "valid", claim: true });
    expect((await preview(made.token, ajeno)).json).toMatchObject({ status: "valid", claim: true, claimMember: { displayName: "Peque" }, role: "LIMITED", household: { name: "Casa" }, alreadyMember: false });

    const reply = await claim(ajeno, made.token);
    expect([reply.status, reply.json]).toEqual([200, { householdId: id, alreadyMember: false }]);
    const { updatedAt: _then, syncFloorRevision: _floor, userId: noAccount, ...fixed } = before;
    const { updatedAt: _now, syncFloorRevision: _newFloor, userId, ...after } = await server.member(peque);
    expect(noAccount).toBeNull();
    expect(userId).toBe(ajeno.id);
    // Lo único nuevo: su tarjeta de «Primeros pasos», como cualquiera que entra en un hogar.
    expect(after).toEqual({ ...fixed, preferences: { firstSteps: "open" } });
    expect(await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", id).execute()).toHaveLength(4);
    expect(await integrationDb().selectFrom("core_reminder_assignee").select("memberId").where("reminderId", "=", reminder).execute()).toEqual([{ memberId: peque }]);
    expect((await ajeno.send("GET", H(id))).json["member"]).toEqual({ id: peque, displayName: "Peque", role: "LIMITED" });
    expect((await inviteRow(made.id)).usedCount).toBe(1);

    expect((await server.activity(id, "core.member.joined")).at(-1)).toMatchObject({ actorMemberId: peque, refId: peque });
    const notices = await integrationDb().selectFrom("core_notification as n").innerJoin("core_member as m", "m.id", "n.recipientMemberId").select("m.displayName").where("n.householdId", "=", id).where("n.type", "=", "core.member.joined").orderBy("m.displayName").execute();
    expect(notices.map((row) => row.displayName)).toEqual(["Adela", "Olga"]);

    // Repetir es inocuo; con el enlace gastado no entra nadie más.
    expect((await claim(ajeno, made.token)).json).toEqual({ householdId: id, alreadyMember: true });
    expect(outcome(await claim(await server.person("Tarde"), made.token))).toEqual([409, "INVITE_EXHAUSTED"]);
    expect(outcome(await invite(olga, peque))).toEqual([409, "MEMBER_ALREADY_CLAIMED"]);
  });

  it("RF-NUC-33: el registro con el enlace crea la cuenta ya dentro de la ficha, sin cambiarle el nombre", async () => {
    const made = await linkFor();
    const email = `nueva-${createId()}@fogarr.test`;
    const register = () => server.call("POST", "/api/v1/register", { name: "Nombre de la cuenta", email, password: PASSWORD, inviteToken: made.token });
    expect((await register()).status).toBeLessThan(300);
    const user = await integrationDb().selectFrom("core_user").select("id").where("email", "=", email).executeTakeFirstOrThrow();
    expect(await server.member(peque)).toMatchObject({ userId: user.id, displayName: "Peque", role: "LIMITED", status: "ACTIVE" });
    expect(outcome(await server.call("POST", "/api/v1/register", { name: "Otra", email: `x${email}`, password: PASSWORD, inviteToken: made.token }))).toEqual([403, "INVITE_REQUIRED"]);
    expect((await olga.send("GET", H(id, "/members"))).json["items"]).toHaveLength(4);
  });

  it("RF-NUC-33 (permisos): solo OWNER y ADMIN crean el enlace, sin rol ni usos, y para un miembro ACTIVO y sin cuenta de SU hogar", async () => {
    expect((await invite(adela, peque)).status).toBe(201);
    expect((await invite(mario, peque)).status).toBe(403);
    expect((await invite(ajeno, peque)).status).toBe(404);
    for (const extra of [{ role: "ADMIN" }, { role: "LIMITED" }, { maxUses: 1 }, { maxUses: 5 }]) expect((await invite(olga, peque, extra)).status, JSON.stringify(extra)).toBe(422);

    const other = await server.household(ajeno, "Ajena");
    const foreign = await server.join(other, null, "MEMBER", "De otra casa");
    expect((await invite(olga, foreign)).status).toBe(404);
    expect((await invite(olga, "no-existe")).status).toBe(404);
    expect(outcome(await invite(olga, (await server.memberOf(id, mario))?.id ?? ""))).toEqual([409, "MEMBER_ALREADY_CLAIMED"]);

    // Quien borró su cuenta (RF-NUC-17) queda LEFT y sin ella: nadie se queda con su historial.
    const former = await server.join(id, null, "MEMBER", "Antiguo miembro");
    await integrationDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", former).execute();
    expect((await invite(olga, former)).status).toBe(404);
  });

  it("RF-NUC-33: un enlace nuevo para la misma ficha revoca el anterior, y la lista dice de quién es", async () => {
    const first = await linkFor();
    const second = await linkFor();
    expect(outcome(await claim(ajeno, first.token))).toEqual([409, "INVITE_REVOKED"]);
    const items = await listed();
    expect(items.map((item) => [item["id"], item["status"], item["role"], item["maxUses"]])).toEqual(expect.arrayContaining([[first.id, "REVOKED", "LIMITED", 1], [second.id, "VALID", "LIMITED", 1]]));
    expect(items.every((item) => (item["claimMember"] as { memberId: string } | null)?.memberId === peque)).toBe(true);
    expect(await server.activity(id, "core.invite.revoked")).toHaveLength(1);
    // A la vez: acaba habiendo uno vivo.
    await Promise.all([invite(olga, peque), invite(adela, peque), invite(olga, peque)]);
    expect((await listed()).filter((item) => item["status"] === "VALID")).toHaveLength(1);
  });

  it("RF-NUC-33: expulsar a ese miembro deja el enlace inservible y su ficha intacta", async () => {
    const made = await linkFor();
    expect((await olga.send("DELETE", H(id, `/members/${peque}`))).status).toBe(200);
    expect((await preview(made.token)).json).toEqual({ status: "claimed", claim: true });
    const seen = (await preview(made.token, ajeno)).json;
    expect(seen).toEqual({ status: "claimed", claim: true, alreadyMember: false });
    expect(outcome(await claim(ajeno, made.token))).toEqual([409, "MEMBER_ALREADY_CLAIMED"]);
    expect(outcome(await server.call("POST", "/api/v1/register", { name: "X", email: `r-${createId()}@fogarr.test`, password: PASSWORD, inviteToken: made.token }))).toEqual([403, "INVITE_REQUIRED"]);
    expect(await server.member(peque)).toMatchObject({ userId: null, status: "REMOVED" });
    expect((await listed()).find((item) => item["id"] === made.id)).toMatchObject({ status: "REVOKED" });
  });

  it("RF-NUC-33: quien ya es miembro no gasta el enlace, y quien tuvo su propia ficha no ocupa otra", async () => {
    const made = await linkFor();
    expect((await claim(mario, made.token)).json).toEqual({ householdId: id, alreadyMember: true });
    expect((await inviteRow(made.id)).usedCount).toBe(0);
    const own = (await server.memberOf(id, mario))?.id ?? "";
    expect((await mario.send("DELETE", H(id, `/members/${own}`))).status).toBe(200);
    expect(outcome(await claim(mario, made.token))).toEqual([409, "CLAIM_HAS_MEMBERSHIP"]);
    expect(await server.member(peque)).toMatchObject({ userId: null, status: "ACTIVE" });
    expect(await server.member(own)).toMatchObject({ userId: mario.id, status: "LEFT" });
    expect((await inviteRow(made.id)).usedCount).toBe(0);
    expect((await claim(ajeno, made.token)).status).toBe(200);
  });

  it("RF-NUC-33: el rol es el que tiene la ficha AL canjear, y solo ese", async () => {
    const made = await linkFor();
    expect((await olga.send("PATCH", H(id, `/members/${peque}`), { role: "MEMBER", displayName: "Peque Mayor" })).status).toBe(200);
    expect((await preview(made.token, ajeno)).json).toMatchObject({ role: "MEMBER", claimMember: { displayName: "Peque Mayor" } });
    await claim(ajeno, made.token);
    expect(await server.member(peque)).toMatchObject({ role: "MEMBER", displayName: "Peque Mayor", userId: ajeno.id });
  });

  it("RF-NUC-33 (carrera): dos personas canjean a la vez y entra una; un enlace viejo revivido tampoco da la ficha de otro", async () => {
    const rival = await server.person("Rival");
    const made = await linkFor();
    const replies = await Promise.all([claim(ajeno, made.token), claim(rival, made.token)]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const owner = (await server.member(peque)).userId;
    expect([ajeno.id, rival.id]).toContain(owner);
    // Aunque el enlace volviera a tener usos, la ficha ya es de alguien.
    await integrationDb().updateTable("core_household_invite").set({ usedCount: 0 }).where("id", "=", made.id).execute();
    expect(outcome(await claim(owner === ajeno.id ? rival : ajeno, made.token))).toEqual([409, "MEMBER_ALREADY_CLAIMED"]);
    expect((await server.member(peque)).userId).toBe(owner);
  });

  it("RF-NUC-33 (qué ve): lo de su ficha y nada más; ni listas privadas ajenas ni la bandeja de otros", async () => {
    const list = createId();
    const olgaMember = (await server.memberOf(id, olga))?.id ?? "";
    await seedReplicated([id], (trx) => trx.insertInto("lists_list").values({ id: list, householdId: id, name: "Regalo", visibility: "PRIVATE", ownerMemberId: olgaMember, createdByMemberId: olgaMember }).execute());
    await claim(ajeno, (await linkFor()).token);
    expect((await ajeno.send("GET", H(id, "/lists"))).text).not.toContain("Regalo");
    expect((await ajeno.send("GET", H(id, `/lists/${list}`))).status).toBe(404);
    expect((await ajeno.send("GET", H(id, "/notifications"))).json["items"]).toEqual([]);
    const { syncFloorRevision } = await server.member(peque);
    const { syncRevision } = await integrationDb().selectFrom("core_household").select("syncRevision").where("id", "=", id).executeTakeFirstOrThrow();
    expect(syncFloorRevision).toBe(syncRevision);
  });

  it("RF-NUC-33: un hogar archivado no admite el enlace, y desactivar a quien lo creó lo invalida", async () => {
    const made = await linkFor();
    await integrationDb().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", olga.id).execute();
    const disabled = await claim(ajeno, made.token);
    await integrationDb().updateTable("core_user").set({ disabledAt: null }).where("id", "=", olga.id).execute();
    expect(outcome(disabled)).toEqual([409, "INVITE_REVOKED"]);
    await olga.send("POST", H(id, "/status"), { status: "ARCHIVED" });
    expect(outcome(await claim(ajeno, made.token))).toEqual([409, "INVITE_CLOSED"]);
    expect(outcome(await invite(olga, peque))).toEqual([409, "HOUSEHOLD_NOT_WRITABLE"]);
  });
});
