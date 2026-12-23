import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import type { ResolveIssueOutput } from "@fogarr/module-maintenance/contract";
import { canTransitionIssue } from "@fogarr/module-maintenance/domain/issues";
import { MAINTENANCE_ISSUE_STATUSES, type Asset, type Intervention, type Issue, type IssueComment, type IssueSummary, type Property } from "@fogarr/module-maintenance/domain/types";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { syncAppointments } from "@/modules/maintenance/server/issue-records";
import { onMemberLeft } from "@/modules/maintenance/server/member-events";
import { at, day, startIssuesHarness, today, type IssuesHarness } from "./maintenance-issues.harness";
import { withoutGenerated } from "@/core/testing/generated";

// Incidencias de Mantenimiento contra PostgreSQL REAL (docs/spec/06-mantenimiento.md, apartado 3.6).

type Page = { items: IssueSummary[]; nextCursor: string | null };

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: incidencias (PostgreSQL)", () => {
  let h: IssuesHarness;
  beforeAll(async () => {
    h = await startIssuesHarness("fogarr_man_issues");
  });
  afterAll(() => h?.stop());

  const I = (id: string, rest = "") => h.M(`/issues/${id}${rest}`);
  const issueRow = (id: string) => integrationDb().selectFrom("maintenance_issue").selectAll().where("id", "=", id).executeTakeFirstOrThrow();

  it("RF-MAN-33 (a): basta el título; hereda la vivienda por defecto o la de su elemento", async () => {
    const { ana, property, asset } = await h.newHome();
    expect(await h.open(ana)).toMatchObject({
      title: "Gotera", propertyId: property.id, propertyName: "Piso", assetId: null, severity: "NORMAL", status: "OPEN", reportedByMemberId: ana.memberId, assignedToMemberId: null,
      isUnderWarranty: false, comments: [], interventions: [], canUpdate: true, allowedStatuses: ["IN_PROGRESS", "WAITING", "RESOLVED", "DISCARDED"],
    });
    const village = await h.ok<Property>(ana, "POST", h.M("/properties"), { name: "Pueblo" });
    const stove = await h.ok<Asset>(ana, "POST", h.M("/assets"), { name: "Estufa", propertyId: village.id });
    const room = await h.ok(ana, "POST", h.M(`/properties/${village.id}/rooms`), { name: "Salón" });
    expect(await h.open(ana, { assetId: stove.id, roomId: room["id"] })).toMatchObject({ propertyId: village.id, assetName: "Estufa", roomName: "Salón" });
    const attempt = async (body: Record<string, unknown>) => {
      const reply = await h.send(ana, "POST", h.M("/issues"), { title: "x", ...body });
      return [reply.status, reply.json["code"]];
    };
    expect((await attempt({ assetId: stove.id, propertyId: property.id }))[0]).toBe(422);
    expect((await attempt({ roomId: room["id"] }))[0]).toBe(422);
    expect((await attempt({ assignedToMemberId: createId() }))[0]).toBe(422);
    await h.ok(ana, "POST", h.M(`/assets/${asset.id}/retire`), { retiredOn: today() });
    expect(await attempt({ assetId: asset.id })).toEqual([409, "ASSET_RETIRED"]);
    await integrationDb().updateTable("maintenance_property").set({ archivedAt: new Date() }).where("id", "=", village.id).execute();
    expect(await attempt({ propertyId: village.id })).toEqual([409, "PROPERTY_ARCHIVED"]);
  });

  it("RF-MAN-33 (c): una urgente avisa a todos menos a quien la abre, y también la que pasa a serlo; editarla después no repite el aviso", async () => {
    const { ana, join, homeId } = await h.newHome();
    const [carlos, eva] = [await join("MEMBER"), await join("LIMITED")];
    const { id } = await h.open(eva, { severity: "URGENT" });
    expect(await h.notices(homeId, "urgentReported")).toEqual([ana.memberId, carlos.memberId].sort());
    const calm = await h.open(ana, { title: "Bombilla" });
    expect(await h.notices(homeId, "urgentReported")).toHaveLength(2);
    await h.ok(carlos, "PATCH", I(calm.id), { severity: "URGENT" });
    expect(await h.notices(homeId, "urgentReported")).toEqual([ana.memberId, ana.memberId, carlos.memberId, eva.memberId].sort());
    await h.ok(carlos, "PATCH", I(id), { title: "Gotera en el baño" });
    expect(await h.notices(homeId, "urgentReported")).toHaveLength(4);
    const inbox = await h.ok<{ items: Array<{ title: string; body: string; path: string }> }>(ana, "GET", "/notifications");
    expect(inbox.items.at(-1)).toMatchObject({ title: "Incidencia urgente: Gotera", body: "LIMITED ha avisado de una avería en Piso", path: `/h/${homeId}/maintenance/issues/${id}` });
  });

  it("RF-MAN-33 (d): repetir el alta con el mismo id, seguida o a la vez, deja una sola incidencia y un solo aviso", async () => {
    const { ana, join, homeId } = await h.newHome();
    const carlos = await join("MEMBER");
    const id = createId();
    const body = { id, title: "Fuga", severity: "URGENT" };
    const replies = await Promise.all([1, 2, 3].map(() => h.send(ana, "POST", h.M("/issues"), body)));
    expect(replies.map((reply) => [reply.status, reply.json["id"]])).toEqual([[201, id], [201, id], [201, id]]);
    expect((await h.open(ana, body)).id).toBe(id);
    expect(await h.notices(homeId, "urgentReported")).toEqual([carlos.memberId]);
    expect((await h.activity(homeId)).map((row) => row.event)).toEqual(["maintenance.issue.reported"]);
    for (const [person, other] of [[ana, { ...body, title: "Otra" }], [carlos, body], [(await h.newHome()).ana, body]] as const) expect((await h.send(person, "POST", h.M("/issues"), other)).status).toBe(409);
  });

  it("RF-MAN-34 (a, c): solo valen las transiciones de la tabla; `waitingFor` vive en la espera y reabrir conserva la solución", async () => {
    for (const from of MAINTENANCE_ISSUE_STATUSES) {
      // Un hogar por estado: cada clave admite 120 peticiones por minuto.
      const { ana } = await h.newHome();
      for (const to of MAINTENANCE_ISSUE_STATUSES) {
        const { id } = await h.open(ana);
        if (from === "RESOLVED") await h.ok(ana, "POST", I(id, "/resolve"), { resolution: "Junta nueva" });
        else if (from !== "OPEN") await h.ok(ana, "POST", I(id, "/status"), { status: from, waitingFor: "recambio" });
        const before = await h.read(ana, id);
        expect(before).toMatchObject({ status: from, waitingFor: from === "WAITING" ? "recambio" : null, resolvedOn: from === "RESOLVED" ? today() : null });
        expect(before.allowedStatuses.includes(to), `${from} → ${to}`).toBe(canTransitionIssue(from, to));
        const reply = to === "RESOLVED" ? await h.send(ana, "POST", I(id, "/resolve"), {}) : await h.send(ana, "POST", I(id, "/status"), { status: to });
        expect([reply.status, reply.json["code"]], `${from} → ${to}`).toEqual(canTransitionIssue(from, to) ? [200, undefined] : [409, "INVALID_ISSUE_TRANSITION"]);
        const after = await h.read(ana, id);
        expect(after.status).toBe(canTransitionIssue(from, to) ? to : from);
        if (canTransitionIssue(from, to)) expect(after).toMatchObject({ waitingFor: null, resolution: from === "RESOLVED" ? "Junta nueva" : null, resolvedOn: to === "RESOLVED" ? today() : null });
      }
    }
  });

  it("RF-MAN-34 (b): cada cambio queda en la actividad, sin descripciones ni importes; lo que no cambia nada, no", async () => {
    const { ana, homeId } = await h.newHome();
    const { id } = await h.open(ana, { description: "secreto uno", estimatedCostCents: 7777 });
    await h.ok(ana, "PATCH", I(id), { severity: "HIGH", description: "secreto dos", estimatedCostCents: 8888 });
    await h.ok(ana, "PATCH", I(id), { severity: "HIGH", contactId: null, appointmentAt: null });
    await h.ok(ana, "POST", I(id, "/status"), { status: "WAITING", waitingFor: "secreto tres" });
    await h.ok(ana, "POST", I(id, "/resolve"), { resolution: "secreto cuatro" });
    await h.ok(ana, "POST", I(id, "/status"), { status: "OPEN" });
    const rows = await h.activity(homeId);
    expect(rows.map((row) => row.event.split(".").at(-1))).toEqual(["reported", "updated", "updated", "resolved", "reopened"]);
    expect(rows[1]?.changes).toEqual({ severity: { from: "NORMAL", to: "HIGH" }, description: { from: null, to: null } });
    expect(rows[2]?.changes).toEqual({ status: { from: "OPEN", to: "WAITING" } });
    expect(withoutGenerated(JSON.stringify(rows))).not.toMatch(/secreto|7777|8888/);
  });

  it("RF-MAN-33, RF-MAN-34 (permisos): LIMITED abre, edita y descarta las suyas sin repartir trabajo ni ver importes; las de otros, 403", async () => {
    const { ana, join, property, asset } = await h.newHome();
    const [carlos, eva] = [await join("MEMBER"), await join("LIMITED")];
    const contactId = await h.contact(ana);
    const forbidden = [{ assignedToMemberId: carlos.memberId }, { contactId }, { appointmentAt: at(48) }, { estimatedCostCents: 100 }];
    for (const body of forbidden) expect((await h.send(eva, "POST", h.M("/issues"), { title: "x", ...body })).status, JSON.stringify(body)).toBe(403);
    const mine = await h.open(eva, { description: "Gotea", severity: "HIGH", assetId: asset.id, propertyId: property.id, assignedToMemberId: eva.memberId, isUnderWarranty: true, photoAttachmentIds: [await h.upload(eva)] });
    expect(mine).toMatchObject({ canUpdate: true, allowedStatuses: ["DISCARDED"], attachmentCount: 1 });
    for (const body of forbidden) expect((await h.send(eva, "PATCH", I(mine.id), body)).status, JSON.stringify(body)).toBe(403);
    // Quien gestiona pone lo demás, y reenviarlo sin cambios no estorba a quien edita la suya.
    const appointmentAt = at(48);
    await h.ok(carlos, "PATCH", I(mine.id), { assignedToMemberId: carlos.memberId, contactId, appointmentAt, estimatedCostCents: 4321 });
    expect(await h.ok(eva, "PATCH", I(mine.id), { title: "Gotera del grifo", assignedToMemberId: carlos.memberId, contactId, appointmentAt })).toMatchObject({ title: "Gotera del grifo", estimatedCostCents: null });
    expect((await h.send(eva, "PATCH", I(mine.id), { assignedToMemberId: eva.memberId })).status).toBe(403);
    expect((await h.send(eva, "PATCH", I(mine.id), { estimatedCostCents: null })).status).toBe(403);
    expect((await issueRow(mine.id)).estimatedCostCents).toBe(4321);

    const others = await h.open(ana);
    expect(await h.read(eva, others.id)).toMatchObject({ canUpdate: false, allowedStatuses: [] });
    expect((await h.send(eva, "PATCH", I(others.id), { title: "x" })).status).toBe(403);
    for (const [id, status] of [[others.id, "DISCARDED"], [others.id, "OPEN"], [mine.id, "IN_PROGRESS"], [mine.id, "WAITING"]] as const) expect((await h.send(eva, "POST", I(id, "/status"), { status })).status, status).toBe(403);
    expect((await h.send(eva, "POST", I(mine.id, "/resolve"), {})).status).toBe(403);
    expect(await h.ok(eva, "POST", I(mine.id, "/status"), { status: "DISCARDED" })).toMatchObject({ status: "DISCARDED", canUpdate: false, allowedStatuses: [] });
    // Cerrada ya no es suya: ni editarla ni reabrirla.
    expect((await h.send(eva, "PATCH", I(mine.id), { title: "x" })).status).toBe(403);
    expect((await h.send(eva, "POST", I(mine.id, "/status"), { status: "OPEN" })).status).toBe(403);
    expect((await h.send(carlos, "DELETE", I(mine.id))).status).toBe(403);
  });

  it("RF-MAN-34: el responsable nuevo recibe su aviso, salvo que se la quede uno mismo; al resolverla se avisa a quien la abrió", async () => {
    const { ana, join, homeId } = await h.newHome();
    const [carlos, eva] = [await join("MEMBER"), await join("LIMITED")];
    const { id } = await h.open(eva);
    await h.ok(carlos, "PATCH", I(id), { assignedToMemberId: carlos.memberId });
    expect(await h.notices(homeId, "assigned")).toEqual([]);
    await h.ok(ana, "PATCH", I(id), { assignedToMemberId: eva.memberId });
    await h.ok(ana, "PATCH", I(id), { assignedToMemberId: eva.memberId, title: "Otra" });
    expect(await h.notices(homeId, "assigned")).toEqual([eva.memberId]);
    await h.ok(carlos, "POST", I(id, "/resolve"), {});
    expect(await h.notices(homeId, "resolved")).toEqual([eva.memberId]);
    await h.ok(carlos, "POST", I((await h.open(carlos)).id, "/resolve"), {});
    expect(await h.notices(homeId, "resolved")).toEqual([eva.memberId]);
  });

  it("RF-MAN-34: los comentarios salen en orden y avisan a quien la abrió y al responsable, nunca a su autor", async () => {
    const { ana, join, homeId } = await h.newHome();
    const [carlos, eva] = [await join("MEMBER", "Carlos"), await join("LIMITED")];
    const { id } = await h.open(eva);
    await h.ok(ana, "PATCH", I(id), { assignedToMemberId: carlos.memberId });
    const say = (person: typeof ana, body: string) => h.ok<IssueComment>(person, "POST", I(id, "/comments"), { body });
    expect(await say(ana, "¿Sigue goteando?")).toMatchObject({ issueId: id, authorMemberId: ana.memberId });
    expect(await h.notices(homeId, "commented")).toEqual([carlos.memberId, eva.memberId].sort());
    await say(eva, "Sí");
    expect(await h.notices(homeId, "commented")).toEqual([carlos.memberId, carlos.memberId, eva.memberId].sort());
    await say(carlos, `Voy\n${"a".repeat(200)}`);
    expect((await h.read(ana, id)).comments.map((comment) => comment.body.slice(0, 5))).toEqual(["¿Sigu", "Sí", "Voy\na"]);
    expect((await h.ok<Page>(ana, "GET", h.M("/issues"))).items[0]?.commentCount).toBe(3);
    const inbox = await h.ok<{ items: Array<{ title: string; body: string }> }>(eva, "GET", "/notifications");
    expect(inbox.items[0]).toMatchObject({ title: "Nuevo comentario en Gotera", body: `Carlos: Voy ${"a".repeat(75)}…` });
    // El aviso no se anota en la actividad: el comentario ya se ve en la incidencia.
    expect((await h.activity(homeId)).map((row) => row.event)).not.toContain("maintenance.issue.commented");
  });

  it("RF-MAN-35: la cita tiene un recordatorio con hora para el responsable o para todos, que la sigue en cada cambio", async () => {
    const { ana, join } = await h.newHome();
    const carlos = await join("MEMBER");
    const contactId = await h.contact(ana);
    const first = at(72);
    const { id } = await h.open(ana, { appointmentAt: first });
    expect(await h.visits(id)).toMatchObject([{ status: "PENDING", dueAt: first, titleKey: "maintenance.reminder.appointment", titleParams: { issue: "Gotera" }, leadTimes: [1440, 120], assignees: [] }]);
    const moved = at(96);
    await h.ok(ana, "PATCH", I(id), { appointmentAt: moved, contactId, assignedToMemberId: carlos.memberId });
    expect(await h.visits(id)).toMatchObject([{ status: "PENDING", dueAt: moved, titleParams: { contact: "Fontanería Ruiz", issue: "Gotera" }, assignees: [carlos.memberId] }]);
    const status = async () => (await h.visits(id)).map((row) => row.status);
    await h.ok(ana, "PATCH", I(id), { appointmentAt: null });
    expect(await status()).toEqual(["CANCELLED"]);
    await h.ok(ana, "PATCH", I(id), { appointmentAt: moved });
    expect(await status()).toEqual(["PENDING"]);
    // Cerrarla lo cancela y reabrirla lo repone.
    await h.ok(ana, "POST", I(id, "/resolve"), {});
    expect(await status()).toEqual(["CANCELLED"]);
    await h.ok(ana, "POST", I(id, "/status"), { status: "OPEN" });
    expect(await status()).toEqual(["PENDING"]);
    await h.ok(ana, "POST", I(id, "/status"), { status: "DISCARDED" });
    expect(await status()).toEqual(["CANCELLED"]);
    // Un responsable sin cuenta no se enteraría: el aviso es para todos.
    const noAccount = await join("MEMBER", "Sin cuenta");
    await integrationDb().updateTable("core_member").set({ userId: null }).where("id", "=", noAccount.memberId).execute();
    const orphan = await h.open(ana, { appointmentAt: at(48), assignedToMemberId: noAccount.memberId });
    expect((await h.visits(orphan.id)).map((visit) => visit.assignees)).toEqual([[]]);
    // Si la cita ya ha pasado, no vuelve.
    await integrationDb().updateTable("maintenance_issue").set({ appointmentAt: at(-1) }).where("id", "=", id).execute();
    await h.ok(ana, "POST", I(id, "/status"), { status: "OPEN" });
    expect(await status()).toEqual(["CANCELLED"]);
    expect(await h.visits((await h.open(ana, { appointmentAt: at(-5) })).id)).toEqual([]);
  });

  it("RF-MAN-35 (vivienda archivada y conciliación): calla la cita, la repone al recuperarla y repara lo que falte o sobre", async () => {
    const { ana, property, homeId } = await h.newHome();
    const { id } = await h.open(ana, { appointmentAt: at(72) });
    const state = async () => (await h.visits(id)).map((row) => row.status);
    const archive = (archivedAt: Date | null) => integrationDb().updateTable("maintenance_property").set({ archivedAt }).where("id", "=", property.id).execute();
    await archive(new Date());
    await syncAppointments(h.source(homeId), [id]);
    expect(await state()).toEqual(["CANCELLED"]);
    await archive(null);
    await syncAppointments(h.source(homeId), "all");
    expect(await state()).toEqual(["PENDING"]);
    const before = await integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", homeId).orderBy("id").execute();
    await syncAppointments(h.source(homeId, new Date(Date.now() + 60_000)), "all");
    expect(await integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", homeId).orderBy("id").execute()).toEqual(before);
    // Una cerrada por otra vía: sobra su recordatorio.
    await integrationDb().updateTable("maintenance_issue").set({ status: "DISCARDED" }).where("id", "=", id).execute();
    await syncAppointments(h.source(homeId), "all");
    expect(await state()).toEqual(["CANCELLED"]);
  });

  it("RF-MAN-36, RF-MAN-41: resolver con su trabajo lo deja enlazado a la incidencia y al elemento, con coste y gasto; puede haber varias visitas", async () => {
    const { ana, asset, property, homeId } = await h.newHome();
    const contactId = await h.contact(ana);
    const { id } = await h.open(ana, { assetId: asset.id, contactId });
    const visit = await h.ok<Intervention>(ana, "POST", h.M("/interventions"), { title: "Primera visita", issueId: id, performedOn: day(-2) });
    expect(visit).toMatchObject({ issueId: id, issueTitle: "Gotera", assetId: asset.id, propertyId: property.id });
    const invoice = await h.upload(ana);
    const done = await h.ok<ResolveIssueOutput>(ana, "POST", I(id, "/resolve"), { resolvedOn: day(-1), resolution: "Junta nueva", intervention: { cost: { amountCents: 6000 }, invoiceAttachmentIds: [invoice], notes: "Volverá a mirar" } });
    expect(done.issue).toMatchObject({ status: "RESOLVED", resolvedOn: day(-1), resolution: "Junta nueva", interventions: [{ title: "Gotera" }, { title: "Primera visita" }] });
    expect(done.intervention).toMatchObject({ kind: "REPAIR", title: "Gotera", performedOn: day(-1), performedByMemberId: null, contactId, assetId: asset.id, issueId: id, costCents: 6000, cost: { amountCents: 6000 }, attachmentCount: 1 });
    expect(await integrationDb().selectFrom("expenses_expense").select(["amountCents", "originId", "date"]).where("householdId", "=", homeId).execute()).toEqual([{ amountCents: 6000, originId: done.intervention?.id, date: day(-1) }]);
    expect(await h.ok(ana, "GET", h.M(`/interventions?issueId=${id}`))).toMatchObject({ totalCostCents: 6000, items: [{ title: "Gotera" }, { title: "Primera visita" }] });
    const outcome = await integrationDb().selectFrom("core_activity").select("event").where("householdId", "=", homeId).where("event", "in", ["maintenance.issue.resolved", "maintenance.intervention.recorded"]).execute();
    expect(outcome).toHaveLength(3);
    // Sin coste, sin contacto y sin trabajo también se resuelve.
    const plain = await h.ok<ResolveIssueOutput>(ana, "POST", I((await h.open(ana)).id, "/resolve"), {});
    expect(plain).toMatchObject({ intervention: null, issue: { status: "RESOLVED", resolvedOn: today() } });
    const byMe = await h.ok<ResolveIssueOutput>(ana, "POST", I((await h.open(ana)).id, "/resolve"), { intervention: { title: "Apretar", kind: "OTHER" } });
    expect(byMe.intervention).toMatchObject({ title: "Apretar", kind: "OTHER", performedByMemberId: ana.memberId, assetId: null });
  });

  it("RF-MAN-36 (validación): ni fechas futuras ni otra vivienda o elemento; si el trabajo falla, la incidencia sigue abierta", async () => {
    const { ana, asset } = await h.newHome();
    const village = await h.ok<Property>(ana, "POST", h.M("/properties"), { name: "Pueblo" });
    const { id } = await h.open(ana, { appointmentAt: at(48) });
    for (const body of [{ resolvedOn: day(3) }, { intervention: { performedOn: day(3) } }, { intervention: { performedByMemberId: createId() } }]) expect((await h.send(ana, "POST", I(id, "/resolve"), body)).status, JSON.stringify(body)).toBe(422);
    expect((await h.send(ana, "POST", I(id, "/resolve"), { intervention: { contactId: createId() } })).status).toBe(404);
    expect(await h.read(ana, id)).toMatchObject({ status: "OPEN", interventions: [] });
    expect((await h.visits(id)).map((row) => row.status)).toEqual(["PENDING"]);
    for (const body of [{ assetId: asset.id }, { propertyId: village.id }]) expect((await h.send(ana, "POST", h.M("/interventions"), { title: "x", issueId: id, ...body })).status).toBe(422);
    expect((await h.send(ana, "POST", h.M("/interventions"), { title: "x", issueId: createId() })).status).toBe(404);
  });

  it("RF-MAN-36 (a la vez): dos personas la resuelven y queda un trabajo, un gasto y un 409", async () => {
    const { ana, join, homeId } = await h.newHome();
    const carlos = await join("MEMBER");
    const { id } = await h.open(ana, { appointmentAt: at(48) });
    const replies = await Promise.all([ana, carlos, ana, carlos].map((person) => h.send(person, "POST", I(id, "/resolve"), { intervention: { cost: { amountCents: 5000 } } })));
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409, 409, 409]);
    expect(replies.filter((reply) => reply.status === 409).map((reply) => reply.json["code"])).toEqual(["INVALID_ISSUE_TRANSITION", "INVALID_ISSUE_TRANSITION", "INVALID_ISSUE_TRANSITION"]);
    expect(await integrationDb().selectFrom("maintenance_intervention").select("id").where("issueId", "=", id).execute()).toHaveLength(1);
    expect(await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", homeId).execute()).toHaveLength(1);
  });

  it("RF-MAN-37: presupuestos como documentos e importe estimado, que solo ve quien puede ver costes", async () => {
    const { ana, join } = await h.newHome();
    const eva = await join("LIMITED");
    const [quote, photo] = [await h.upload(ana), await h.upload(ana, "foto.pdf")];
    const { id } = await h.open(ana, { estimatedCostCents: 12345, documentAttachmentIds: [quote], photoAttachmentIds: [photo] });
    const links = async () => (await integrationDb().selectFrom("core_attachment_link").select(["role", "attachmentId"]).where("refId", "=", id).execute()).map((row) => `${row.role}:${row.attachmentId}`).sort();
    expect(await links()).toEqual([`document:${quote}`, `photo:${photo}`]);
    expect(await h.read(ana, id)).toMatchObject({ estimatedCostCents: 12345, attachmentCount: 2 });
    expect(withoutGenerated(JSON.stringify(await h.read(eva, id)))).not.toContain("12345");
    await h.ok(ana, "PATCH", I(id), { documentAttachmentIds: [] });
    expect(await links()).toEqual([`photo:${photo}`]);
    expect(await h.ok(ana, "PATCH", I(id), { estimatedCostCents: null })).toMatchObject({ estimatedCostCents: null });
  });

  it("RF-MAN-33, RF-MAN-34 (lista): sin filtro, las pendientes de la más grave a la más leve y por antigüedad, sin saltos entre páginas; las cerradas, de lo último a lo más antiguo", async () => {
    const { ana, asset, property } = await h.newHome();
    const ids: Record<string, string> = {};
    for (const [title, severity] of [["leve", "LOW"], ["grave 1", "HIGH"], ["urgente 1", "URGENT"], ["normal", "NORMAL"], ["grave 2", "HIGH"], ["urgente 2", "URGENT"]] as const) ids[title] = (await h.open(ana, { title, severity, ...(title === "normal" ? { assetId: asset.id } : {}) })).id;
    const expected = ["urgente 1", "urgente 2", "grave 1", "grave 2", "normal", "leve"];
    const titles: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: Page = await h.ok<Page>(ana, "GET", h.M(`/issues?limit=2${cursor ? `&cursor=${cursor}` : ""}`));
      titles.push(...page.items.map((item) => item.title));
      cursor = page.nextCursor;
    }
    expect(titles).toEqual(expected);
    const list = async (query: string) => (await h.ok<Page>(ana, "GET", h.M(`/issues?${query}`))).items.map((item) => item.title);
    await h.ok(ana, "POST", I(ids["leve"] as string, "/resolve"), { resolvedOn: day(-1) });
    await h.ok(ana, "POST", I(ids["urgente 1"] as string, "/resolve"), { resolvedOn: day(-5) });
    await h.ok(ana, "POST", I(ids["normal"] as string, "/resolve"), {});
    await h.ok(ana, "POST", I(ids["grave 1"] as string, "/status"), { status: "DISCARDED" });
    expect(await list("")).toEqual(["urgente 2", "grave 2"]);
    expect(await list("status=RESOLVED")).toEqual(["normal", "leve", "urgente 1"]);
    expect(await list("status=DISCARDED")).toEqual(["grave 1"]);
    expect(await list("status=ALL")).toEqual(["urgente 2", "grave 2", "normal", "urgente 1", "grave 1", "leve"]);
    expect(await list(`status=ALL&assetId=${asset.id}`)).toEqual(["normal"]);
    expect(await list("status=ALL&severity=LOW")).toEqual(["leve"]);
    // Lo de una vivienda archivada, solo pidiéndola.
    await integrationDb().updateTable("maintenance_property").set({ archivedAt: new Date() }).where("id", "=", property.id).execute();
    expect(await list("")).toEqual([]);
    expect(await list(`propertyId=${property.id}`)).toHaveLength(2);
  });

  it("RF-MAN-49 (incidencias): el inicio enseña las cinco más graves con su total por gravedad, y respeta la vivienda", async () => {
    const { ana } = await h.newHome();
    for (const severity of ["LOW", "LOW", "HIGH", "URGENT", "NORMAL", "NORMAL"]) await h.open(ana, { title: severity, severity });
    await h.ok(ana, "POST", I((await h.open(ana, { severity: "URGENT" })).id, "/resolve"), {});
    const { openIssues } = await h.ok<{ openIssues: Page & { total: number; bySeverity: unknown } }>(ana, "GET", h.M("/overview"));
    expect(openIssues.items.map((item) => item.title)).toEqual(["URGENT", "HIGH", "NORMAL", "NORMAL", "LOW"]);
    expect(openIssues).toMatchObject({ total: 6, bySeverity: [{ severity: "URGENT", count: 1 }, { severity: "HIGH", count: 1 }, { severity: "NORMAL", count: 2 }, { severity: "LOW", count: 2 }] });
    const village = await h.ok<Property>(ana, "POST", h.M("/properties"), { name: "Pueblo" });
    expect(await h.ok(ana, "GET", h.M(`/overview?propertyId=${village.id}`))).toMatchObject({ openIssues: { items: [], total: 0, bySeverity: [] } });
  });

  it("RF-MAN-34 (borrar): se van sus comentarios, su cita y sus adjuntos; sus trabajos se quedan", async () => {
    const { ana, join } = await h.newHome();
    const berta = await join("ADMIN");
    const { id } = await h.open(ana, { appointmentAt: at(48), documentAttachmentIds: [await h.upload(ana)] });
    await h.ok(ana, "POST", I(id, "/comments"), { body: "Hola" });
    const work = await h.ok<Intervention>(ana, "POST", h.M("/interventions"), { title: "Visita", issueId: id });
    expect(await h.ok(berta, "DELETE", I(id))).toEqual({ id, deleted: true });
    expect((await h.send(ana, "GET", I(id))).status).toBe(404);
    expect(await h.ok(ana, "GET", h.M(`/interventions/${work.id}`))).toMatchObject({ title: "Visita", issueId: null, issueTitle: null });
    expect((await h.visits(id)).map((row) => row.status)).toEqual(["CANCELLED"]);
    expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("refId", "=", id).execute()).toEqual([]);
    expect(await integrationDb().selectFrom("maintenance_issue_comment").select("id").where("issueId", "=", id).execute()).toEqual([]);
  });

  it("RF-MAN-12 (a), RF-MAN-10 (a) (incidencias): un elemento con incidencias no se borra, y al moverlo se mueven con él", async () => {
    const { ana, asset, property } = await h.newHome();
    expect((await h.ok<Asset>(ana, "GET", h.M(`/assets/${asset.id}`))).hasHistory).toBe(false);
    const room = await h.ok(ana, "POST", h.M(`/properties/${property.id}/rooms`), { name: "Cocina" });
    const { id } = await h.open(ana, { assetId: asset.id, roomId: room["id"], appointmentAt: at(48) });
    expect((await h.ok<Asset>(ana, "GET", h.M(`/assets/${asset.id}`))).hasHistory).toBe(true);
    const reply = await h.send(ana, "DELETE", h.M(`/assets/${asset.id}`));
    expect([reply.status, reply.json["code"]]).toEqual([409, "ASSET_HAS_HISTORY"]);
    const village = await h.ok<Property>(ana, "POST", h.M("/properties"), { name: "Pueblo" });
    await h.ok(ana, "PATCH", h.M(`/assets/${asset.id}`), { propertyId: village.id });
    expect(await h.read(ana, id)).toMatchObject({ propertyId: village.id, assetId: asset.id, roomId: null });
    expect((await h.visits(id)).map((row) => row.status)).toEqual(["PENDING"]);
    // La incidencia no se lleva sola a otra vivienda mientras sea de ese elemento.
    expect((await h.send(ana, "PATCH", I(id), { propertyId: property.id })).status).toBe(422);
    expect(await h.ok(ana, "PATCH", I(id), { assetId: null, propertyId: property.id })).toMatchObject({ assetId: null, propertyId: property.id });
  });

  it("RF-MAN-31 (incidencias): quien se va deja de llevar las abiertas y su cita pasa a ser de todos; las cerradas conservan quién se ocupó", async () => {
    const { ana, join, homeId } = await h.newHome();
    const carlos = await join("MEMBER");
    const mine = await h.open(ana, { assignedToMemberId: carlos.memberId, appointmentAt: at(48) });
    const closed = await h.open(ana, { assignedToMemberId: carlos.memberId });
    await h.ok(ana, "POST", I(closed.id, "/resolve"), {});
    await integrationDb().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", carlos.memberId).execute();
    const leave = () =>
      onMemberLeft({ id: createId(), event: "core.member.left", payload: { memberId: carlos.memberId }, actor: { kind: "user", memberId: ana.memberId }, occurredAt: new Date(), householdId: homeId, db: h.source(homeId).db, now: new Date() });
    await leave();
    await leave();
    expect((await h.read(ana, mine.id)).assignedToMemberId).toBeNull();
    expect((await h.read(ana, closed.id)).assignedToMemberId).toBe(carlos.memberId);
    expect(await h.visits(mine.id)).toMatchObject([{ status: "PENDING", assignees: [] }]);
    // Reabrirla no se la devuelve a quien ya no está.
    expect(await h.ok(ana, "POST", I(closed.id, "/status"), { status: "OPEN" })).toMatchObject({ assignedToMemberId: null });
  });

  it("RNF-NUC-01 (incidencias): lo de otro hogar responde 404, igual que lo que no existe, y no se puede enlazar", async () => {
    const [home, other] = [await h.newHome(), await h.newHome()];
    const theirs = await h.open(other.ana, { appointmentAt: at(48) });
    const missing = await h.send(home.ana, "GET", I(createId()));
    expect(missing.status).toBe(404);
    for (const [method, rest, body] of [["GET", ""], ["PATCH", "", { title: "x" }], ["DELETE", ""], ["POST", "/status", { status: "DISCARDED" }], ["POST", "/resolve", {}], ["POST", "/comments", { body: "x" }]] as const) {
      expect(await h.send(home.ana, method, I(theirs.id, rest), body), `${method} ${rest}`).toEqual(missing);
    }
    expect((await h.send(home.ana, "GET", I(theirs.id), undefined, other.homeId)).status).toBe(404);
    const contactId = await h.contact(other.ana);
    const mine = await h.open(home.ana);
    for (const [body, status] of [[{ assetId: other.asset.id }, 404], [{ propertyId: other.property.id }, 404], [{ contactId }, 404], [{ assignedToMemberId: other.ana.memberId }, 422]] as const) {
      expect((await h.send(home.ana, "POST", h.M("/issues"), { title: "x", ...body })).status, JSON.stringify(body)).toBe(status);
      expect((await h.send(home.ana, "PATCH", I(mine.id), body)).status, JSON.stringify(body)).toBe(status);
    }
    expect((await h.send(home.ana, "POST", h.M("/interventions"), { title: "x", issueId: theirs.id })).status).toBe(404);
    expect((await h.ok<Page>(home.ana, "GET", h.M(`/issues?status=ALL&cursor=${theirs.id}`))).items).toEqual([]);
    expect(await h.read(other.ana, theirs.id)).toMatchObject({ status: "OPEN", comments: [] });
  });

  it("RF-MAN-34 (orden de bloqueo): editar, resolver, mover el elemento, borrar el contacto y conciliar a la vez no acaba en un 500", async () => {
    const { ana, asset, property, homeId, join } = await h.newHome();
    const carlos = await join("MEMBER");
    const village = await h.ok<Property>(ana, "POST", h.M("/properties"), { name: "Pueblo" });
    for (let round = 0; round < 12; round += 1) {
      const contactId = await h.contact(ana);
      const issues: Issue[] = [];
      for (let index = 0; index < 3; index += 1) issues.push(await h.open(ana, { assetId: asset.id, contactId, appointmentAt: at(48 + index), assignedToMemberId: carlos.memberId }));
      const [a, b, c] = issues.map((issue) => issue.id) as [string, string, string];
      const replies = await Promise.all([
        h.send(ana, "PATCH", I(a), { title: "Otra", appointmentAt: at(70) }),
        h.send(carlos, "POST", I(b, "/resolve"), { intervention: { cost: { amountCents: 100 } } }),
        h.send(ana, "PATCH", h.M(`/assets/${asset.id}`), { propertyId: round % 2 === 0 ? village.id : property.id }),
        h.send(carlos, "POST", h.M("/interventions"), { title: "Visita", issueId: a, cost: { amountCents: 100 } }),
        h.send(ana, "DELETE", `/contacts/${contactId}`),
        h.send(ana, "DELETE", I(c)),
        h.send(carlos, "POST", I(a, "/comments"), { body: "Hola" }),
        h.send(ana, "POST", h.M("/issues"), { title: "Nueva", assetId: asset.id, appointmentAt: at(80) }),
        syncAppointments(h.source(homeId), "all").then(() => ({ status: 200, json: {} })),
      ]);
      expect(replies.map((reply) => reply.status).filter((status) => status >= 500), JSON.stringify(replies.map((reply) => reply.status))).toEqual([]);
    }
  });
});
