import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { logger } from "@/core/kernel";
import { configureMail, MailError, mailSettings, type MailSettings } from "@/core/mail";
import { deliverPendingEmail, EMAIL_DELIVER_JOB, EMAIL_MAX_ATTEMPTS, EMAIL_WAIT_MS, emailRetryDelayMs } from "@/core/notifications";
import { scanReminders } from "@/core/reminders";
import { integrationDatabaseAvailable } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { coreJobs } from "./bootstrap";
import { MINUTE, PASSWORD, startNoticeMailHarness, type Home, type NoticeMailHarness, type Person } from "./notice-mail.harness";

// Avisos por correo (RF-NUC-92) de extremo a extremo contra PostgreSQL real y un servidor SMTP FALSO
// y local. Ningún correo sale de la máquina.

describe.skipIf(!integrationDatabaseAvailable())("avisos por correo (PostgreSQL y SMTP falso)", () => {
  let h: NoticeMailHarness;
  let real: MailSettings;
  let ana: Person;
  let berta: Person;
  let casa: Home;
  const logLines: string[] = [];
  /** Instante de los avisos de cada prueba y el de su entrega. */
  const T0 = new Date("2027-03-10T10:00:00Z");
  const after = (minutes: number, from = T0) => new Date(from.getTime() + minutes * MINUTE);
  const DUE = after(EMAIL_WAIT_MS / MINUTE);

  beforeAll(async () => {
    h = await startNoticeMailHarness("fogarr_notice_mail");
    await seedExpenses({ db: h.db() } as Parameters<typeof seedExpenses>[0]);
    real = { ...mailSettings() };
    for (const level of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void logLines.push(JSON.stringify(args, (_key, value: unknown) => (value instanceof Error ? value.stack : value))));
    }
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await h?.stop();
  });
  beforeEach(async () => {
    configureMail(real);
    await h.reset();
    [ana, berta] = [await h.person("Ana"), await h.person("Berta")];
    casa = await h.home("Casa", ana, [[berta, "MEMBER"]]);
    await withMail(berta, casa, "lists", "expenses");
  });

  const withMail = async (who: Person, home: Home, ...scopes: string[]) => {
    const reply = await h.prefer(who, home.id, { rows: scopes.map((scope) => ({ scope, email: true })) });
    expect(reply.status, reply.text).toBe(200);
  };
  const statuses = async (home: Home, who?: Person) => (await h.rowsOf(home, who)).map((row) => row.emailStatus);
  const subjectOf = (who: Person) => h.mailsTo(who).map((mail) => mail.headers.get("subject"));
  const inboxOf = (home: Home) => `https://fogarr.test/h/${home.id}/notifications`;

  // ------------------------------------------------------------------ Qué queda pendiente

  it("RF-NUC-92: sin SMTP nada queda pendiente, y activarlo después no envía lo anterior; el trabajo solo existe con SMTP", async () => {
    configureMail({});
    await h.notice(ana, casa, [berta], {}, T0);
    expect(await statuses(casa, berta)).toEqual(["SKIPPED"]);
    expect(await deliverPendingEmail({ now: DUE })).toEqual({ mails: 0, sent: 0, skipped: 0, failed: 0, retried: 0 });
    configureMail(real);
    await deliverPendingEmail({ now: DUE });
    expect(h.smtp.connections).toBe(0);
    const names = (smtp: object) => coreJobs({ FOGARR_ACTIVITY_RETENTION_DAYS: 730, FOGARR_BACKUP_CRON: "off", FOGARR_BACKUP_KEEP: 7, FOGARR_DATA_DIR: "/tmp", FOGARR_PUSH: "off", ...smtp }).map((job) => job.name);
    expect(names({})).not.toContain(EMAIL_DELIVER_JOB);
    expect(names({ FOGARR_SMTP_URL: "smtp://x" })).toContain(EMAIL_DELIVER_JOB);
  });

  it("RF-NUC-92, RF-NUC-94: por correo solo va lo que cada persona admite: ni un módulo sin encender, ni `push: false`, ni `email: false`, ni lo general del hogar, ni una cuenta desactivada", async () => {
    const carlos = await h.person("Carlos");
    const otra = await h.home("Otra", ana, [[berta, "MEMBER"], [carlos, "MEMBER"]]);
    await withMail(carlos, otra, "lists");
    await h.db().updateTable("core_user").set({ disabledAt: T0 }).where("id", "=", carlos.id).execute();
    await h.notice(ana, otra, [berta, carlos], {}, T0);
    await h.notice(ana, casa, [berta], { push: false }, T0);
    await h.notice(ana, casa, [berta], { email: false }, T0);
    await h.notice(ana, casa, [berta], { type: "core.member.joined", ref: { moduleId: "core", entityType: "member", entityId: "x" } }, T0);
    expect([...(await statuses(otra)), ...(await statuses(casa))]).toEqual(Array(5).fill("SKIPPED"));
    await h.notice(ana, casa, [berta], {}, T0);
    expect((await statuses(casa)).filter((status) => status === "PENDING")).toHaveLength(1);
  });

  // ------------------------------------------------------------------ Entrega

  it("RF-NUC-92: sale pasados 15 minutos, una vez, con su título, su texto, el enlace a la entidad y cómo dejar de recibirlo; nada de ello llega al registro", async () => {
    await h.notice(ana, casa, [berta], {}, T0);
    await deliverPendingEmail({ now: after(14) });
    expect(h.smtp.connections).toBe(0);
    expect(await deliverPendingEmail({ now: DUE })).toMatchObject({ mails: 1, sent: 1 });
    await deliverPendingEmail({ now: after(60) });
    const [mail, ...rest] = h.mailsTo(berta);
    expect(rest).toEqual([]);
    expect(mail?.to).toEqual([berta.email]);
    expect(mail?.headers.get("subject")).toBe("Compra del sábado · Casa");
    for (const part of ["Ana se ha unido al hogar", `https://fogarr.test/h/${casa.id}/lists/${await h.listOf(casa)}`, "https://fogarr.test/account/notifications", "«Casa»"]) {
      expect(mail?.text).toContain(part);
      expect(mail?.html).toContain(part);
    }
    expect(await statuses(casa, berta)).toEqual(["SENT"]);
    const log = logLines.join("\n");
    for (const secret of [berta.email, "Compra del sábado", await h.listOf(casa)]) expect(log).not.toContain(secret);
  });

  it("RF-NUC-92: va en el idioma de quien lo recibe", async () => {
    const xoan = await h.person("Xoan", { locale: "gl" });
    const outra = await h.home("Outra", ana, [[xoan, "MEMBER"]]);
    await withMail(xoan, outra, "lists");
    await h.notice(ana, outra, [xoan], { titleKey: "core.notifications.memberJoined.title" }, T0);
    await deliverPendingEmail({ now: DUE });
    expect(subjectOf(xoan)).toEqual(["Novo membro · Outra"]);
    expect(h.mailsTo(xoan)[0]?.html).toContain('lang="gl"');
  });

  it("RF-NUC-92: varios avisos de un hogar van en UN correo, también los que aún esperaban; los de otro hogar, en el suyo", async () => {
    const playa = await h.home("Playa", ana, [[berta, "MEMBER"]]);
    await withMail(berta, playa, "lists");
    await h.notice(ana, casa, [berta], { params: { title: "Primera", name: "Ana" } }, T0);
    await h.notice(ana, casa, [berta], { params: { title: "Segunda", name: "Ana" } }, after(14));
    await h.notice(ana, playa, [berta], { params: { title: "Tercera", name: "Ana" } }, T0);
    expect(await deliverPendingEmail({ now: DUE })).toMatchObject({ mails: 2, sent: 3 });
    expect(subjectOf(berta).sort()).toEqual(["2 avisos en Casa", "Tercera · Playa"]);
    const mail = h.mailsTo(berta).find((candidate) => candidate.headers.get("subject")?.includes("Casa"));
    expect(mail?.text).toMatch(/Segunda[\s\S]*Primera/);
    expect(mail?.text).not.toContain("Tercera");
    await deliverPendingEmail({ now: after(40) });
    expect(h.mailsTo(berta)).toHaveLength(2);
  });

  it("RF-NUC-92: tras un apagón, lo de más de 24 horas no se envía y el resto es un solo correo por hogar que nombra 10 y cuenta los demás", async () => {
    const back = after(2 * 24 * 60);
    for (let index = 0; index < 5; index += 1) await h.notice(ana, casa, [berta], {}, after(index));
    for (let index = 0; index < 25; index += 1) await h.notice(ana, casa, [berta], { params: { title: `Aviso n.º ${index}.`, name: "Ana" } }, after(-60 - index, back));
    expect(await deliverPendingEmail({ now: back })).toMatchObject({ mails: 1, sent: 25, failed: 5 });
    await deliverPendingEmail({ now: after(30, back) });
    expect(subjectOf(berta)).toEqual(["25 avisos en Casa"]);
    const text = h.mailsTo(berta)[0]?.text ?? "";
    expect(text.match(/Aviso n\.º/g)).toHaveLength(10);
    expect(text).toContain("Aviso n.º 0.");
    expect(text).toContain("Y 15 avisos más en tu bandeja");
  });

  it("RF-NUC-92: leído, silenciado, sin acceso al módulo, de alguien que ya no está o con el módulo desactivado: no sale", async () => {
    const cases: [string, (home: Home) => Promise<unknown>][] = [
      ["leído", (home) => berta.send("POST", `/api/v1/households/${home.id}/notifications/read`, {})],
      ["silenciado", (home) => h.prefer(berta, home.id, { muted: true })],
      ["ámbito apagado", (home) => h.prefer(berta, home.id, { rows: [{ scope: "lists", email: false }] })],
      ["sin acceso", (home) => h.db().insertInto("core_member_module_access").values({ householdId: home.id, memberId: h.memberOf(home, berta), moduleId: "lists", access: "NONE" }).execute()],
      ["módulo desactivado", (home) => h.db().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", home.id).where("moduleId", "=", "lists").execute()],
      ["baja", (home) => h.db().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", h.memberOf(home, berta)).execute()],
    ];
    for (const [name, change] of cases) {
      const home = await h.home(name, ana, [[berta, "MEMBER"]]);
      await withMail(berta, home, "lists");
      await h.notice(ana, home, [berta], {}, T0);
      expect(await statuses(home, berta), name).toEqual(["PENDING"]);
      await change(home);
      await deliverPendingEmail({ now: DUE });
      expect(await statuses(home, berta), name).toEqual(["SKIPPED"]);
    }
    await h.notice(ana, casa, [berta], {}, T0);
    await h.db().updateTable("core_user").set({ disabledAt: T0 }).where("id", "=", berta.id).execute();
    await deliverPendingEmail({ now: DUE });
    expect(await statuses(casa, berta)).toEqual(["SKIPPED"]);
    expect(h.smtp.connections).toBe(0);
  });

  it("RF-NUC-92, RF-NUC-94: los de seguridad de la cuenta salen ya, cada uno en su correo y aunque el hogar esté silenciado", async () => {
    await h.prefer(berta, casa.id, { muted: true });
    const enqueued: string[] = [];
    configureMail({ ...real, enqueue: async (job) => (enqueued.push(job), "id") });
    const account = { ref: { moduleId: "core", entityType: "account", entityId: "security" } } as const;
    await h.notice(ana, casa, [berta], { ...account, type: "core.account.adminPasswordLink", titleKey: "core.notifications.adminPasswordLink.title", bodyKey: "core.notifications.adminPasswordLink.body" }, T0);
    await h.notice(ana, casa, [berta], { ...account, type: "core.account.adminTwoFactorRemoved", titleKey: "core.notifications.adminTwoFactorRemoved.title", bodyKey: "core.notifications.adminTwoFactorRemoved.body" }, T0);
    await vi.waitFor(() => expect(enqueued).toContain(EMAIL_DELIVER_JOB), 3_000);
    expect(await deliverPendingEmail({ now: T0 })).toMatchObject({ mails: 2, sent: 2 });
    expect(subjectOf(berta).sort()).toEqual(["Enlace para cambiar tu contraseña", "Verificación en dos pasos quitada"]);
    for (const mail of h.mailsTo(berta)) {
      expect(mail.text).toContain("https://fogarr.test/account/security");
      expect(mail.text).toContain("se envía siempre");
      expect(mail.text).not.toContain("/account/notifications");
    }
  });

  // ------------------------------------------------------------------ Resueltos

  it("RF-NUC-92, RF-GAS-38, RF-GAS-39: un pago confirmado, rechazado o cancelado antes de que salga no se envía; corregido, solo el importe nuevo", async () => {
    const settle = async (amountCents: number) => {
      const reply = await ana.send("POST", `/api/v1/households/${casa.id}/expenses/settlements`, { toMemberId: h.memberOf(casa, berta), amountCents });
      expect(reply.status, reply.text).toBe(201);
      return `/api/v1/households/${casa.id}/expenses/settlements/${String(reply.json.id)}`;
    };
    for (const [who, action] of [[berta, "confirm"], [berta, "reject"], [ana, "cancel"]] as const) {
      const url = await settle(1_000);
      expect((await statuses(casa, berta)).at(-1), action).toBe("PENDING");
      const done = await who.send("POST", `${url}/${action}`, {});
      expect(done.status, done.text).toBe(200);
      expect(await statuses(casa, berta), action).not.toContain("PENDING");
    }
    const url = await settle(2_000);
    expect((await ana.send("PATCH", url, { amountCents: 3_333 })).status).toBe(200);
    await deliverPendingEmail({ now: new Date(Date.now() + 16 * MINUTE) });
    expect(h.mailsTo(berta)).toHaveLength(1);
    expect(h.mailsTo(berta)[0]?.text).toContain("33,33");
    expect(h.mailsTo(berta)[0]?.text).not.toContain("20,00");
  });

  it("RF-NUC-92, RF-MAN-36, RF-VEH-18: una tarea, una incidencia o una avería cerradas o borradas antes de que salga su aviso no se envían", async () => {
    await withMail(berta, casa, "maintenance");
    await withMail(ana, casa, "vehicles");
    const ok = async (who: Person, method: string, rest: string, body?: unknown) => {
      const reply = await who.send(method, `/api/v1/households/${casa.id}${rest}`, body);
      expect(reply.status, `${method} ${rest}: ${reply.text}`).toBeLessThan(300);
      return reply.json;
    };
    const pending = async (type: string) => (await h.rowsOf(casa)).filter((row) => row.type === type && row.emailStatus === "PENDING").length;
    const forBerta = h.memberOf(casa, berta);
    const property = await ok(ana, "POST", "/maintenance/properties", { name: "Piso" });

    for (const [method, rest, body] of [["POST", "/resolve", {}], ["POST", "/status", { status: "DISCARDED" }], ["DELETE", "", undefined]] as const) {
      const issue = await ok(ana, "POST", "/maintenance/issues", { title: "Gotera", assignedToMemberId: forBerta });
      expect(await pending("maintenance.issue.assigned")).toBe(1);
      await ok(ana, method, `/maintenance/issues/${issue.id}${rest}`, body);
      expect(await pending("maintenance.issue.assigned"), rest || "borrada").toBe(0);
    }
    const dueDate = new Date().toISOString().slice(0, 10);
    for (const [method, rest, body] of [["POST", "/complete", { occurrenceSeq: 1 }], ["DELETE", "", undefined]] as const) {
      const task = await ok(ana, "POST", "/maintenance/tasks", { title: "Purgar", propertyId: property.id, dueDate, assigneeMemberIds: [forBerta] });
      expect(await pending("maintenance.task.assigned")).toBe(1);
      await ok(ana, method, `/maintenance/tasks/${task.id}${rest}`, body && { ...body, occurrenceSeq: task.occurrenceSeq });
      expect(await pending("maintenance.task.assigned"), rest || "borrada").toBe(0);
    }
    const vehicle = await ok(ana, "POST", "/vehicles/vehicles", { name: "Coche", type: "CAR", energyType: "GASOLINE" });
    for (const close of ["PATCH", "DELETE"] as const) {
      const issue = await ok(berta, "POST", `/vehicles/vehicles/${vehicle.id}/issues`, { title: "Ruido", occurredDate: dueDate });
      expect(await pending("vehicles.issue.reported")).toBe(1);
      await ok(berta, close, `/vehicles/vehicles/${vehicle.id}/issues/${issue.id}`, close === "PATCH" ? { status: "RESOLVED" } : undefined);
      expect(await pending("vehicles.issue.reported"), close).toBe(0);
    }
  });

  it("RF-NUC-92, RF-GAS-75: descartar la revisión de un ticket retira su correo", async () => {
    const created = await berta.send("POST", `/api/v1/households/${casa.id}/expenses/expenses`, { description: "Súper", amountCents: 1_000, date: "2026-12-01" });
    expect(created.status, created.text).toBe(201);
    const expenseId = String(created.json.id);
    const [attachmentId, scanId, owner] = [createId(), createId(), { householdId: casa.id }];
    const memberId = h.memberOf(casa, berta);
    await h.db().insertInto("core_attachment").values({ id: attachmentId, ...owner, mimeType: "image/webp", originalName: "t.webp", sha256: attachmentId, sizeBytes: 1, storageKey: attachmentId }).execute();
    await h.db().insertInto("expenses_receipt_scan").values({ id: scanId, ...owner, attachmentId, expenseId, createdByMemberId: memberId, durationMs: 1, provider: "falso", model: "falso", status: "EMPTY" }).execute();
    await h.db().insertInto("expenses_receipt_scan_request").values({ id: createId(), ...owner, attachmentId, expenseId, requestedByMemberId: memberId, scanId, status: "DONE" }).execute();
    await h.notice(ana, casa, [berta], { type: "expenses.receiptScan.ready", ref: { moduleId: "expenses", entityType: "receiptReview", entityId: expenseId } }, T0);
    expect(await statuses(casa, berta)).toEqual(["PENDING"]);
    const dismissed = await berta.send("POST", `/api/v1/households/${casa.id}/expenses/receipt-scans/${scanId}/dismiss`, {});
    expect(dismissed.status, dismissed.text).toBe(200);
    expect(await statuses(casa, berta)).toEqual(["SKIPPED"]);
  });

  // ------------------------------------------------------------------ Recordatorios

  const DAY = 24 * 60;
  /** Uno pendiente de día completo que venció tres días antes de `T0`, salvo que se diga otra cosa. */
  const reminder = async (values: Record<string, unknown> = {}): Promise<string> => {
    const id = createId();
    await h
      .db()
      .insertInto("core_reminder")
      .values({ id, householdId: casa.id, kind: "core.manual", title: "Cambiar el filtro", dueDate: "2027-03-07", noticedUntil: after(-30 * DAY), ...values })
      .execute();
    return id;
  };
  const remindersOf = async (id: string) => (await h.rowsOf(casa, berta)).filter((row) => row.dedupeKey?.startsWith(`reminder:${id}:`));

  it("RF-NUC-92, RF-NUC-81, RF-NUC-85: de un recordatorio solo se escribe cuando vence, una vez: ni antes, ni el día, ni al volver a avisar", async () => {
    const id = await reminder({ leadTimes: [DAY] });
    const steps: [Date, string][] = [
      [new Date("2027-03-06T08:01:00Z"), "SKIPPED"],
      [new Date("2027-03-07T08:01:00Z"), "SKIPPED"],
      [new Date("2027-03-10T08:01:00Z"), "PENDING"],
    ];
    for (const [now, expected] of steps) {
      await scanReminders({ now });
      expect((await remindersOf(id)).at(-1)?.emailStatus, now.toISOString()).toBe(expected);
    }
    await deliverPendingEmail({ now: new Date("2027-03-10T08:20:00Z") });
    expect(subjectOf(berta)).toEqual(["Cambiar el filtro · Casa"]);
    // Pospuesto ya vencido, vuelve a avisar por push y bandeja, no por correo.
    await h.db().updateTable("core_reminder").set({ snoozedUntil: new Date("2027-03-12T08:00:00Z") }).where("id", "=", id).execute();
    await scanReminders({ now: new Date("2027-03-12T08:01:00Z") });
    expect((await remindersOf(id)).map((row) => row.emailStatus)).toEqual(["SKIPPED", "SKIPPED", "SENT", "SKIPPED"]);
  });

  it("RF-NUC-92, RF-NUC-169: una rutina sin marcar no se escribe por correo", async () => {
    const dueAt = after(-60);
    const id = await reminder({ dueDate: null, dueAt, missedPolicy: "SKIP", overdueNotifyMinutes: 30, leadTimes: [], recurrence: JSON.stringify({ unit: "DAY", every: 1, anchor: "DUE" }), seriesId: createId(), anchorDate: "2027-03-10", anchorTime: "10:00", noticedUntil: after(-50) });
    await scanReminders({ now: T0 });
    expect((await remindersOf(id)).map((row) => row.emailStatus)).toEqual(["SKIPPED"]);
  });

  it("RF-NUC-92: hecho o pospuesto antes de que salga, no sale", async () => {
    const [done, snoozed, kept] = [await reminder(), await reminder({ title: "Pospuesto" }), await reminder({ title: "Sigue" })];
    await scanReminders({ now: T0 });
    await h.db().updateTable("core_reminder").set({ status: "DONE", completedAt: after(5), completedOn: "2027-03-10" }).where("id", "=", done).execute();
    await h.db().updateTable("core_reminder").set({ snoozedUntil: after(DAY) }).where("id", "=", snoozed).execute();
    await deliverPendingEmail({ now: DUE });
    expect(subjectOf(berta)).toEqual(["Sigue · Casa"]);
    expect([done, snoozed, kept].length).toBe(3);
    for (const id of [done, snoozed]) expect((await remindersOf(id)).map((row) => row.emailStatus)).toEqual(["SKIPPED"]);
  });

  it("RF-NUC-92: la salud de una mascota, un contrato y un documento llegan sin decir de qué son; lo demás, con su título", async () => {
    const documentId = createId();
    await h.db().insertInto("core_document").values({ id: documentId, householdId: casa.id, title: "DNI", kind: "policy", searchText: "dni" }).execute();
    const cases: [string, string, string, string, boolean][] = [
      ["pets", "vaccination", "vacuna-de-la-rabia", "Vacuna de la rabia", false],
      ["maintenance", "contract", "contrato-de-la-luz", "Contrato de la luz", false],
      ["core", "document", documentId, "Caduca el DNI", false],
      ["vehicles", "vehicle", "coche1", "ITV del Ibiza", true],
    ];
    for (const [refModule, refType, refId, title, isNamed] of cases) {
      h.smtp.mails.length = 0;
      await h.db().deleteFrom("core_reminder").execute();
      await reminder({ refModule, refType, refId, title });
      await scanReminders({ now: T0 });
      expect(await deliverPendingEmail({ now: DUE }), title).toMatchObject({ mails: 2 });
      const [mail] = h.mailsTo(berta);
      expect(mail?.headers.get("subject"), title).toBe(`${isNamed ? title : "Tienes un aviso nuevo"} · Casa`);
      expect(mail?.text).toContain(isNamed ? `/h/${casa.id}/vehicles/coche1` : inboxOf(casa));
      if (!isNamed) for (const hidden of [title, refType, refId, "venció"]) expect(mail?.raw + (mail?.text ?? "") + (mail?.html ?? ""), title).not.toContain(hidden);
    }
  });

  it("RF-NUC-92, RF-NUC-75: quien pierde el permiso de leer un contrato o un documento mientras espera no recibe su correo", async () => {
    const documentId = createId();
    await h.db().insertInto("core_document").values({ id: documentId, householdId: casa.id, title: "Póliza", kind: "pets.insurancePolicy", searchText: "poliza" }).execute();
    const ids = [await reminder({ refModule: "maintenance", refType: "contract", refId: "c1" }), await reminder({ refModule: "core", refType: "document", refId: documentId })];
    await scanReminders({ now: T0 });
    for (const id of ids) expect((await remindersOf(id)).map((row) => row.emailStatus)).toEqual(["PENDING"]);
    await h.db().updateTable("core_member").set({ role: "LIMITED" }).where("id", "=", h.memberOf(casa, berta)).execute();
    await deliverPendingEmail({ now: DUE });
    expect(h.mailsTo(berta)).toEqual([]);
    for (const id of ids) expect((await remindersOf(id)).map((row) => row.emailStatus)).toEqual(["SKIPPED"]);
  });

  // ------------------------------------------------------------------ Fallos

  it("RF-NUC-92: con el servicio caído el pase se corta, los demás no gastan intento, se espera cada vez más y al volver llega todo en un correo", async () => {
    const carlos = await h.person("Carlos");
    const otra = await h.home("Otra", ana, [[carlos, "MEMBER"]]);
    await withMail(carlos, otra, "lists");
    await h.notice(ana, casa, [berta], {}, T0);
    await h.notice(ana, otra, [carlos], {}, after(1));
    h.smtp.reply = (command) => (command === "CONNECT" ? "421 ahora no" : null);
    const now = after(20);
    expect(await deliverPendingEmail({ now })).toMatchObject({ mails: 0, retried: 1 });
    expect(h.smtp.connections).toBe(1);
    expect((await h.rowsOf(casa, berta))[0]).toMatchObject({ emailStatus: "PENDING", emailAttempts: 1, emailNextAttemptAt: new Date(now.getTime() + emailRetryDelayMs(1)) });
    expect((await h.rowsOf(otra, carlos))[0]).toMatchObject({ emailStatus: "PENDING", emailAttempts: 0 });

    h.smtp.reply = () => null;
    await h.notice(ana, casa, [berta], {}, after(21));
    await deliverPendingEmail({ now: after(23) });
    expect(subjectOf(berta)).toEqual(["2 avisos en Casa"]);
    expect(h.mailsTo(carlos)).toHaveLength(1);
  });

  it("RF-NUC-92: tras 6 intentos se da por fallido, y un pase interrumpido no envía nada", async () => {
    await h.notice(ana, casa, [berta], {}, T0);
    await deliverPendingEmail({ now: DUE, signal: AbortSignal.abort() });
    expect(h.smtp.connections).toBe(0);
    h.smtp.reply = (command) => (command === "CONNECT" ? "421 ahora no" : null);
    let now = DUE;
    for (let attempt = 1; attempt <= EMAIL_MAX_ATTEMPTS; attempt += 1) {
      await deliverPendingEmail({ now });
      now = new Date(now.getTime() + emailRetryDelayMs(attempt));
    }
    expect((await h.rowsOf(casa, berta))[0]).toMatchObject({ emailStatus: "FAILED", emailAttempts: EMAIL_MAX_ATTEMPTS, emailNextAttemptAt: null });
    const { connections } = h.smtp;
    await deliverPendingEmail({ now });
    expect(h.smtp.connections).toBe(connections);
  });

  it("RF-NUC-92: un aviso nuevo no gasta los intentos de los que esperan un reintento", async () => {
    await h.notice(ana, casa, [berta], {}, T0);
    h.smtp.reply = (command) => (command === "CONNECT" ? "421 ahora no" : null);
    let now = DUE;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await deliverPendingEmail({ now });
      now = new Date(now.getTime() + emailRetryDelayMs(attempt));
    }
    // El primero espera más de lo que dura una reserva: el segundo vence y sale solo.
    const waiting = (await h.rowsOf(casa, berta))[0];
    const start = new Date((waiting?.emailNextAttemptAt?.getTime() ?? 0) - 10 * MINUTE);
    await h.notice(ana, casa, [berta], { params: { title: "Nuevo", name: "Ana" } }, new Date(start.getTime() - EMAIL_WAIT_MS));
    await deliverPendingEmail({ now: start });
    const rows = await h.rowsOf(casa, berta);
    expect(rows.find((row) => row.id === waiting?.id)).toMatchObject({ emailAttempts: 3, emailNextAttemptAt: waiting?.emailNextAttemptAt });
    expect(rows.find((row) => row.id !== waiting?.id)).toMatchObject({ emailAttempts: 1 });
  });

  it("RF-NUC-92: lo que quizá ya ha salido se repite una vez, no seis", async () => {
    await h.notice(ana, casa, [berta], {}, T0);
    let sends = 0;
    configureMail({ ...real, transport: { send: async () => { sends += 1; throw new MailError("TIMEOUT", true, true); } } });
    await deliverPendingEmail({ now: DUE });
    expect(await statuses(casa, berta)).toEqual(["PENDING"]);
    for (const minutes of [20, 60, 600]) await deliverPendingEmail({ now: after(minutes) });
    expect([sends, await statuses(casa, berta)]).toEqual([2, ["FAILED"]]);
  });

  it("RF-NUC-92: una dirección rechazada no frena a los demás ni se reintenta; un «ahora no» sí", async () => {
    const [carlos, dora] = [await h.person("Carlos"), await h.person("Dora")];
    const otra = await h.home("Otra", ana, [[berta, "MEMBER"], [carlos, "MEMBER"], [dora, "MEMBER"]]);
    for (const who of [berta, carlos, dora]) await withMail(who, otra, "lists");
    await h.notice(ana, otra, [berta, carlos, dora], {}, T0);
    h.smtp.reply = (command) => (!command.startsWith("RCPT") ? null : command.includes(berta.email) ? "550 no existe" : command.includes(carlos.email) ? "451 ahora no" : null);
    expect(await deliverPendingEmail({ now: DUE })).toMatchObject({ mails: 1, sent: 1, failed: 1, retried: 1 });
    expect([await statuses(otra, berta), await statuses(otra, carlos), await statuses(otra, dora)]).toEqual([["FAILED"], ["PENDING"], ["SENT"]]);
  });

  it("RF-NUC-92: entregas a la vez, un solo correo; mientras uno se envía, lo nuevo espera", async () => {
    for (let index = 0; index < 5; index += 1) await h.notice(ana, casa, [berta], {}, T0);
    const results = await Promise.all(Array.from({ length: 4 }, () => deliverPendingEmail({ now: DUE })));
    expect(results.map((result) => result.mails).sort()).toEqual([0, 0, 0, 1]);
    expect(subjectOf(berta)).toEqual(["5 avisos en Casa"]);

    // La reserva de un proceso que murió enviando caduca y se reintenta.
    await h.notice(ana, casa, [berta], { params: { title: "Reservado", name: "Ana" } }, after(20));
    await h.db().updateTable("core_notification").set({ emailAttempts: 1, emailNextAttemptAt: after(45) }).where("householdId", "=", casa.id).where("emailStatus", "=", "PENDING").execute();
    await h.notice(ana, casa, [berta], { params: { title: "Nuevo", name: "Ana" } }, after(26));
    await deliverPendingEmail({ now: after(41) });
    expect(h.mailsTo(berta)).toHaveLength(1);
    await deliverPendingEmail({ now: after(45) });
    expect(subjectOf(berta).at(-1)).toBe("2 avisos en Casa");
  });

  it("RF-NUC-28, RF-NUC-92: un hogar a la espera de borrarse no escribe; el aviso del borrado y el de su recuperación, sí, y después sale lo que siga siendo reciente", async () => {
    const personal = createId();
    await h.db().insertInto("core_household").values({ id: personal, name: "Personal", type: "PERSONAL", timezone: "Europe/Madrid", createdByUserId: berta.id }).execute();
    await h.db().insertInto("core_member").values({ id: createId(), householdId: personal, userId: berta.id, displayName: "Berta", role: "OWNER" }).execute();
    // Con la hora real: el borrado y la recuperación van por la API.
    const now = new Date();
    const due = after(20, now);
    await h.notice(ana, casa, [berta], {}, now);
    const removed = await ana.send("DELETE", `/api/v1/households/${casa.id}`, { confirmName: "Casa", password: PASSWORD });
    expect(removed.status, removed.text).toBe(200);

    expect(await deliverPendingEmail({ now: due })).toMatchObject({ mails: 1, sent: 1, skipped: 0 });
    expect(subjectOf(berta)).toEqual(["Se va a borrar el hogar «Casa»"]);
    expect(await statuses(casa, berta)).toEqual(["PENDING"]);

    const restored = await ana.send("POST", `/api/v1/household-removals/${casa.id}/restore`);
    expect(restored.status, restored.text).toBe(200);
    await deliverPendingEmail({ now: due });
    expect(subjectOf(berta).slice(1).sort()).toEqual(["Compra del sábado · Casa", "Se ha recuperado el hogar «Casa»"]);
    expect(h.mailsTo(ana)).toEqual([]);
  });

  it("RF-NUC-92: un nombre de hogar o un título con saltos de línea no crea cabeceras, y el HTML sale escapado", async () => {
    await h.db().updateTable("core_household").set({ name: "Casa\r\nBcc: malo@fogarr.test" }).where("id", "=", casa.id).execute();
    await h.notice(ana, casa, [berta], { params: { title: "Hola\r\nBcc: otro@fogarr.test\r\n\r\n<script>alert(1)</script>", name: '<img src="x">' } }, T0);
    await deliverPendingEmail({ now: DUE });
    const [mail] = h.mailsTo(berta);
    expect(mail?.to).toEqual([berta.email]);
    expect([mail?.headers.has("bcc"), mail?.headers.has("cc")]).toEqual([false, false]);
    expect(mail?.headers.get("to")).toBe(berta.email);
    expect(mail?.html).not.toMatch(/<script|<img/);
    expect(mail?.html).toContain("&lt;script&gt;");
    expect(h.smtp.commands.filter((command) => command.includes("malo@") || command.includes("otro@"))).toEqual([]);
  });
});
