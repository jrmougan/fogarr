import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { backupJob, readLastBackup, runBackup } from "@/core/backup";
import { logger } from "@/core/kernel";
import { configureMail, mailSettings } from "@/core/mail";
import { deliverPendingEmail } from "@/core/notifications";
import { integrationDatabaseAvailable, withFailingInserts } from "@/core/testing/integration";
import { startNoticeMailHarness, type NoticeMailHarness, type Person } from "./notice-mail.harness";

// Aviso de que la copia automática ha fallado (RF-NUC-130), con PostgreSQL y un SMTP falso. `pg_dump` es
// un ejecutable de mentira: estas pruebas no necesitan el cliente de PostgreSQL.

const TYPE = "core.account.backupFailed";
const REASON = "motivo-reconocible-de-pg-dump-0123456789";

describe.skipIf(!integrationDatabaseAvailable())("aviso de copia fallida (PostgreSQL y SMTP falso)", () => {
  let server: NoticeMailHarness;
  let root = "";
  let dataDir = "";
  let broken = "";
  let working = "";
  let ana: Person;
  let bea: Person;
  let mario: Person;
  let clock = Date.now();

  const db = () => server.db();
  const executable = (name: string, script: string): string => {
    const file = path.join(root, name);
    writeFileSync(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  /** Cada copia, un minuto después de la anterior: el nombre del fichero sale de la hora. */
  const tick = () => new Date((clock += 60_000));
  /** Un intento de la copia automática, como lo lanza la cola. */
  async function attempt(number: number, pgDump = broken): Promise<void> {
    const handler = await backupJob({ cron: null, keep: 7, dataDir, pgDump }).handler();
    await handler(null, { id: createId(), attempt: number, signal: new AbortController().signal, now: tick() });
  }
  const failAttempt = (number: number) => expect(attempt(number)).rejects.toThrow(REASON);
  /** Una noche en la que fallan los tres intentos. */
  async function badNight(): Promise<void> {
    for (const number of [1, 2, 3]) await failAttempt(number);
  }
  const manual = (kind: "web" | "manual", pgDump: string) => runBackup({ kind, dataDir, now: tick(), pgDump });
  const notices = () =>
    db()
      .selectFrom("core_notification as n")
      .innerJoin("core_member as m", "m.id", "n.recipientMemberId")
      .innerJoin("core_household as h", "h.id", "n.householdId")
      .select(["m.userId", "h.type", "n.householdId", "n.params", "n.emailStatus"])
      .where("n.type", "=", TYPE)
      .execute();
  const notified = async () => (await notices()).map((row) => row.userId).sort();
  const both = () => [ana.id, bea.id].sort();
  const personalOf = async (who: Person) =>
    (await db().selectFrom("core_member as m").innerJoin("core_household as h", "h.id", "m.householdId").select("h.id").where("m.userId", "=", who.id).where("h.type", "=", "PERSONAL").executeTakeFirstOrThrow()).id;

  async function account(name: string, values: { isInstanceAdmin?: boolean; disabledAt?: Date } = {}, personal = true): Promise<Person> {
    const who = await server.person(name);
    if (personal) {
      const householdId = createId();
      await db().insertInto("core_household").values({ id: householdId, name: "Personal", type: "PERSONAL", timezone: "Europe/Madrid" }).execute();
      await db().insertInto("core_member").values({ id: createId(), householdId, userId: who.id, displayName: name, role: "OWNER" }).execute();
    }
    if (Object.keys(values).length > 0) await db().updateTable("core_user").set(values).where("id", "=", who.id).execute();
    return who;
  }
  const setAdmin = (people: readonly Person[], isInstanceAdmin: boolean) => db().updateTable("core_user").set({ isInstanceAdmin }).where("id", "in", people.map((who) => who.id)).execute();

  beforeAll(async () => {
    server = await startNoticeMailHarness("fogarr_backup_notice");
    root = mkdtempSync(path.join(tmpdir(), "fogarr-aviso-copia-reconocible-"));
    dataDir = path.join(root, "datos");
    broken = executable("pg_dump-roto", `echo "${REASON}" >&2\nexit 1`);
    working = executable("pg_dump-bueno", 'echo "SELECT 1;"');
    ana = await account("Ana", { isInstanceAdmin: true });
    bea = await account("Bea", { isInstanceAdmin: true });
    mario = await account("Mario");
    await account("Dora", { isInstanceAdmin: true, disabledAt: new Date() });
    // Administradora sin hogar personal: no hay dónde avisarla, y no impide avisar a las demás.
    await account("Sira", { isInstanceAdmin: true }, false);
  });
  beforeEach(async () => {
    await server.reset();
    await db().deleteFrom("core_notification").execute();
    await db().deleteFrom("core_instance_setting").where("key", "in", ["backupFailureNotice", "lastBackup"]).execute();
  });
  afterAll(async () => {
    await server?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("RF-NUC-130: los intentos 1 y 2 no avisan; el último avisa una vez a cada administrador activo, en su hogar personal, y el trabajo falla con el error de la copia", async () => {
    await failAttempt(1);
    await failAttempt(2);
    expect(await notices()).toEqual([]);
    await failAttempt(3);
    expect(await notified()).toEqual(both());
    expect((await notices()).map((row) => row.type)).toEqual(["PERSONAL", "PERSONAL"]);
    expect(await readLastBackup()).toMatchObject({ status: "failed", kind: "auto" });
  });

  it("RF-NUC-130: el aviso lleva a `/admin/backups` y no dice el motivo ni ninguna ruta", async () => {
    await badNight();
    const inbox = await ana.send("GET", `/api/v1/households/${await personalOf(ana)}/notifications`);
    expect(inbox.json.items).toMatchObject([{ type: TYPE, title: "La copia de seguridad ha fallado", path: "/admin/backups" }]);
    for (const text of [inbox.text, JSON.stringify(await notices())]) for (const secret of [REASON, root]) expect(text).not.toContain(secret);
    const other = await mario.send("GET", `/api/v1/households/${await personalOf(mario)}/notifications`);
    expect(other.json.items).toEqual([]);
  });

  it("RF-NUC-130: la segunda noche seguida no repite; tras una copia automática correcta, el siguiente fallo vuelve a avisar", async () => {
    await badNight();
    await badNight();
    expect(await notified()).toEqual(both());
    await attempt(1, working);
    expect(await readLastBackup()).toMatchObject({ status: "ok", kind: "auto" });
    await badNight();
    expect(await notified()).toEqual([...both(), ...both()].sort());
  });

  it.each(["web", "manual"] as const)("RF-NUC-130: una copia pedida a mano (%s) que falla ni avisa ni abre racha ni la cierra; una correcta la cierra", async (kind) => {
    await expect(manual(kind, broken)).rejects.toThrow(REASON);
    expect(await notices()).toEqual([]);
    await badNight();
    expect(await notified()).toEqual(both());
    await expect(manual(kind, broken)).rejects.toThrow(REASON);
    await badNight();
    expect(await notified()).toEqual(both());
    await manual(kind, working);
    await badNight();
    expect(await notices()).toHaveLength(4);
  });

  it("RF-NUC-130: dos réplicas que fallan a la vez avisan una sola vez", async () => {
    await Promise.all([failAttempt(3), failAttempt(3), failAttempt(3)]);
    expect(await notified()).toEqual(both());
  });

  it("RF-NUC-130: sin ningún administrador a quien avisar la racha no cuenta como avisada", async () => {
    await setAdmin([ana, bea], false);
    try {
      await badNight();
      expect(await notices()).toEqual([]);
    } finally {
      await setAdmin([ana, bea], true);
    }
    await badNight();
    expect(await notified()).toEqual(both());
  });

  it("RF-NUC-130: si no se puede avisar, el error sigue siendo el de la copia, no queda ningún aviso a medias y se intenta la noche siguiente", async () => {
    await failAttempt(1);
    await failAttempt(2);
    const logged = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      // Falla al guardar la marca, con los avisos ya escritos en la misma transacción.
      await withFailingInserts("core_instance_setting", { atCommit: true }, () => failAttempt(3));
      expect(logged.mock.calls.map((call) => call[1])).toContain("no se ha podido avisar de que la copia ha fallado");
    } finally {
      logged.mockRestore();
    }
    expect(await notices()).toEqual([]);
    expect(await readLastBackup()).toMatchObject({ status: "failed" });
    await badNight();
    expect(await notified()).toEqual(both());
  });

  it("RF-NUC-130, RF-NUC-92: con SMTP llega por correo, con el enlace a las copias y sin el motivo; sin él, solo a la bandeja", async () => {
    await badNight();
    await deliverPendingEmail({ now: new Date(clock) });
    expect(server.smtp.mails).toHaveLength(2);
    const [mail] = server.mailsTo(ana);
    expect(mail?.headers.get("subject")).toBe("La copia de seguridad ha fallado");
    expect(mail?.text).toContain("Ver las copias");
    expect(mail?.text).toContain("https://fogarr.test/admin/backups");
    expect(mail?.text).toContain("Recibes este correo porque administras");
    expect(mail?.text).not.toContain("la seguridad de tu cuenta");
    for (const secret of [REASON, root]) expect(mail?.raw).not.toContain(secret);

    const active = { ...mailSettings() };
    await attempt(1, working);
    configureMail({});
    try {
      await badNight();
    } finally {
      configureMail(active);
    }
    await deliverPendingEmail({ now: new Date(clock) });
    expect(server.smtp.mails).toHaveLength(2);
    expect((await notices()).map((row) => row.emailStatus).sort()).toEqual(["SENT", "SENT", "SKIPPED", "SKIPPED"]);
  });
});
