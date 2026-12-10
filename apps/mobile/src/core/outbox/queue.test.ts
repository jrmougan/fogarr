import { describe, expect, it, jest } from "@jest/globals";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { createLocalDatabase, type OutboxEntry, type SqlDriver, type SqlValue } from "@/core/db";
import { BASE_RETRY_DELAY_MS } from "./classify";
import { createOutbox, UPLOAD_PROCEDURE, type OutboxDispatch, type OutboxFiles } from "./queue";

// La cola contra un SQLite REAL (`node:sqlite`, en memoria: las mismas sentencias que
// `expo-sqlite`), con ficheros, envío y reloj falsos.
jest.mock("expo-sqlite", () => ({}));
jest.mock("expo-sqlite/kv-store", () => ({}));
jest.mock("expo-file-system", () => ({}));

function memoryDriver(): SqlDriver {
  const db = new DatabaseSync(":memory:");
  return {
    execSync: (sql) => db.exec(sql),
    runSync: (sql, params: SqlValue[] = []) => ({ changes: Number(db.prepare(sql).run(...params).changes) }),
    getAllSync: <Row>(sql: string, params: SqlValue[] = []) => db.prepare(sql).all(...params) as Row[],
    getFirstSync: <Row>(sql: string, params: SqlValue[] = []) => (db.prepare(sql).get(...params) as Row | undefined) ?? null,
    withTransactionSync: (task) => {
      db.exec("BEGIN");
      try {
        task();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** Ficheros pendientes en memoria: qué copias existen. */
function memoryFiles(): OutboxFiles & { stored: Set<string> } {
  const stored = new Set<string>();
  return {
    stored,
    async adopt(_source, name) {
      const uri = `file:///pending/${name}`;
      stored.add(uri);
      return uri;
    },
    async remove(uri) {
      stored.delete(uri);
    },
    async prune(keep) {
      for (const uri of [...stored]) if (!keep.includes(uri)) stored.delete(uri);
    },
    async clear() {
      stored.clear();
    },
  };
}

const apiError = (status: number, code: string, data: Record<string, unknown> = {}) => Object.assign(new Error(code), { status, code, data });

const NOW = Date.parse("2026-12-10T10:00:00.000Z");

/** Cola con un envío programable: cada llamada consume la siguiente respuesta (`ok` o un error). */
function setup(driver = memoryDriver(), files = memoryFiles()) {
  const local = createLocalDatabase(driver);
  let clock = NOW;
  const sent: Array<{ id: string; key: string; procedure: string }> = [];
  const script: Array<"ok" | Error> = [];
  const dispatch: OutboxDispatch = async (entry) => {
    sent.push({ id: entry.id, key: entry.idempotencyKey, procedure: entry.procedure });
    const next = script.shift() ?? "ok";
    if (next !== "ok") throw next;
  };
  const onRevoked = jest.fn<() => void>();
  const outbox = createOutbox({
    table: local.outbox,
    files,
    dispatch,
    random: (count) => new Uint8Array(randomBytes(count)),
    now: () => clock,
    onRevoked,
  });
  const upload = (householdId = "h1", purpose?: string) =>
    outbox.enqueue({
      householdId,
      procedure: UPLOAD_PROCEDURE,
      input: { householdId },
      attachment: { uri: "file:///cache/foto.jpg", mimeType: "image/jpeg", name: "foto.jpg", extension: "jpg" },
      ...(purpose ? { purpose } : {}),
    });
  const check = (householdId = "h1", itemId = "i1") =>
    outbox.enqueue({ householdId, procedure: "lists.items.check", input: { householdId, listId: "l1", itemId } });
  return { local, outbox, files, sent, script, onRevoked, upload, check, advance: (ms: number) => (clock += ms), driver };
}

describe("RF-NUC-162 (sin cambio optimista ni «editar»): cola de escrituras", () => {
  it("encola con una Idempotency-Key aleatoria, guarda una copia del fichero y persiste en SQLite", async () => {
    const { local, files, upload, check } = setup();
    const first = await upload();
    const second = await check();
    expect(first.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(first.attachmentLocalUri).toBe(`file:///pending/${first.id}.jpg`);
    expect(files.stored.has(first.attachmentLocalUri as string)).toBe(true);
    expect(local.outbox.list().map((entry) => entry.id)).toEqual([first.id, second.id]);
    expect(local.outbox.counts()).toEqual({ pending: 2, sending: 0, failed: 0, total: 2 });
    // Nada de credenciales en lo guardado.
    expect(JSON.stringify(local.outbox.list())).not.toMatch(/fgd_|Bearer/);
  });

  it("solo admite procedimientos offline: true del contrato", async () => {
    const { outbox } = setup();
    await expect(outbox.enqueue({ householdId: "h1", procedure: "core.me.update", input: {} })).rejects.toThrow("no es un procedimiento offline");
    await expect(outbox.enqueue({ householdId: "h1", procedure: UPLOAD_PROCEDURE, input: {} })).rejects.toThrow("necesita un fichero");
  });

  it("al confirmar, la escritura sale de la cola y su copia local se borra", async () => {
    const { outbox, files, local, upload, sent } = setup();
    const entry = await upload();
    expect(await outbox.flush()).toMatchObject({ sent: 1, failed: 0 });
    expect(sent).toEqual([{ id: entry.id, key: entry.idempotencyKey, procedure: UPLOAD_PROCEDURE }]);
    expect(local.outbox.list()).toEqual([]);
    expect(files.stored.size).toBe(0);
  });

  it("se vacía en orden; un fallo pasajero detiene su hogar (lo de detrás espera) pero no los demás", async () => {
    const { outbox, sent, script, upload, check, local } = setup();
    const a1 = await upload("h1");
    const a2 = await check("h1");
    const b1 = await check("h2");
    script.push(new TypeError("Network request failed"));
    const result = await outbox.flush();
    expect(sent.map((item) => item.id)).toEqual([a1.id, b1.id]);
    expect(result).toMatchObject({ sent: 1, waiting: 2 });
    expect(local.outbox.list().map((entry) => entry.id)).toEqual([a1.id, a2.id]);
    expect(local.outbox.get(a1.id)).toMatchObject({ status: "PENDING", attempts: 1, lastErrorCode: "NETWORK", lastErrorStatus: 0 });
  });

  it("reintenta con espera creciente y con la MISMA clave; vaciar a la fuerza no espera", async () => {
    const { outbox, sent, script, upload, local, advance } = setup();
    const entry = await upload();
    script.push(apiError(503, "INTERNAL_SERVER_ERROR"), apiError(502, "BAD_GATEWAY"));
    await outbox.flush();
    expect(local.outbox.get(entry.id)?.nextAttemptAt).toBe(new Date(NOW + BASE_RETRY_DELAY_MS).toISOString());
    // Antes de que venza la espera no se envía.
    advance(BASE_RETRY_DELAY_MS - 1);
    await outbox.flush();
    expect(sent).toHaveLength(1);
    advance(1);
    await outbox.flush();
    expect(sent).toHaveLength(2);
    // La segunda espera es el doble.
    expect(Date.parse(local.outbox.get(entry.id)?.nextAttemptAt as string)).toBe(NOW + BASE_RETRY_DELAY_MS + 2 * BASE_RETRY_DELAY_MS);
    expect(outbox.nextWakeAt()).toBe(NOW + 3 * BASE_RETRY_DELAY_MS);
    // Red recuperada: sin esperar.
    await outbox.flush({ force: true });
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((item) => item.key))).toEqual(new Set([entry.idempotencyKey]));
    expect(local.outbox.list()).toEqual([]);
  });

  it("respeta Retry-After del servidor (429 y 409 «en curso»)", async () => {
    const { outbox, script, upload, local } = setup();
    const entry = await upload();
    script.push(apiError(409, "CONFLICT", { reason: "idempotency-in-progress", retryAfterSeconds: 42 }));
    await outbox.flush();
    expect(local.outbox.get(entry.id)).toMatchObject({ status: "PENDING", lastErrorCode: "IDEMPOTENCY_IN_PROGRESS" });
    expect(local.outbox.get(entry.id)?.nextAttemptAt).toBe(new Date(NOW + 42_000).toISOString());
  });

  it("409 «clave reutilizada» → FAILED con su motivo y sin reintento; «Reintentar» estrena otra clave", async () => {
    const { outbox, sent, script, upload, local } = setup();
    const entry = await upload();
    script.push(apiError(409, "CONFLICT", { reason: "idempotency-key-reused" }));
    expect(await outbox.flush()).toMatchObject({ failed: 1 });
    expect(local.outbox.get(entry.id)).toMatchObject({ status: "FAILED", lastErrorCode: "IDEMPOTENCY_KEY_REUSED", lastErrorStatus: 409 });
    await outbox.flush({ force: true });
    expect(sent).toHaveLength(1);
    expect(outbox.retry(entry.id)).toBe(true);
    const retried = local.outbox.get(entry.id);
    expect(retried?.status).toBe("PENDING");
    expect(retried?.idempotencyKey).not.toBe(entry.idempotencyKey);
    await outbox.flush();
    expect(sent[1]?.key).toBe(retried?.idempotencyKey);
    expect(local.outbox.list()).toEqual([]);
  });

  it("un 4xx de validación → FAILED sin reintento, que no frena a las siguientes; descartar borra la copia", async () => {
    const { outbox, sent, script, upload, check, local, files } = setup();
    const bad = await upload();
    const next = await check();
    script.push(apiError(422, "UNSUPPORTED_FILE_TYPE"));
    expect(await outbox.flush()).toMatchObject({ failed: 1, sent: 1 });
    expect(sent.map((item) => item.id)).toEqual([bad.id, next.id]);
    expect(local.outbox.get(bad.id)).toMatchObject({ status: "FAILED", lastErrorCode: "UNSUPPORTED_FILE_TYPE" });
    // Un reintento con la misma clave: un error no se guarda en el servidor.
    expect(files.stored.has(bad.attachmentLocalUri as string)).toBe(true);
    expect(await outbox.discard(bad.id)).toBe(true);
    expect(local.outbox.list()).toEqual([]);
    expect(files.stored.size).toBe(0);
  });

  it("404 (el objetivo ya no existe) se descarta sin molestar", async () => {
    const { outbox, script, upload, local, files } = setup();
    await upload();
    script.push(apiError(404, "NOT_FOUND"));
    expect(await outbox.flush()).toMatchObject({ discarded: 1, failed: 0 });
    expect(local.outbox.list()).toEqual([]);
    expect(files.stored.size).toBe(0);
  });

  it("401 que sigue tras renovar es pasajero; sin fichero local es FAILED", async () => {
    const { outbox, script, upload, local } = setup();
    const a = await upload("h1");
    const b = await upload("h2");
    script.push(apiError(401, "UNAUTHORIZED"), Object.assign(new Error("x"), { code: "LOCAL_FILE_MISSING" }));
    await outbox.flush();
    expect(local.outbox.get(a.id)).toMatchObject({ status: "PENDING", lastErrorCode: "UNAUTHORIZED" });
    expect(local.outbox.get(b.id)).toMatchObject({ status: "FAILED", lastErrorCode: "LOCAL_FILE_MISSING" });
  });
});

describe("RF-NUC-157: revocación", () => {
  it("DEVICE_REVOKED vacía la cola entera y sus ficheros, avisa y deja de enviar", async () => {
    const { outbox, sent, script, upload, check, local, files, onRevoked } = setup();
    await upload("h1");
    await upload("h2");
    await check("h3");
    script.push(apiError(401, "DEVICE_REVOKED"));
    expect(await outbox.flush()).toMatchObject({ revoked: true, sent: 0 });
    expect(sent).toHaveLength(1);
    expect(local.outbox.list()).toEqual([]);
    expect(files.stored.size).toBe(0);
    expect(onRevoked).toHaveBeenCalledTimes(1);
    // Cerrada: no envía más.
    await expect(upload()).rejects.toThrow("cerrada");
  });

  it("la credencial borrada a medias (NOT_PAIRED) cuenta igual", async () => {
    const { outbox, script, upload, local } = setup();
    await upload();
    script.push(Object.assign(new Error("sin credenciales"), { code: "NOT_PAIRED" }));
    expect(await outbox.flush()).toMatchObject({ revoked: true });
    expect(local.outbox.list()).toEqual([]);
  });
});

describe("RF-NUC-162: persistencia entre arranques", () => {
  it("lo que quedó «enviando» vuelve a pendiente con su misma clave, y se borran las copias huérfanas", async () => {
    const driver = memoryDriver();
    const files = memoryFiles();
    const first = setup(driver, files);
    const entry = await first.upload();
    // El proceso muere a mitad de un envío.
    first.local.outbox.markSending(entry.id, new Date(NOW).toISOString());
    files.stored.add("file:///pending/huerfano.jpg");

    const second = setup(driver, files);
    expect(second.local.outbox.get(entry.id)?.status).toBe("SENDING");
    await second.outbox.recover();
    expect(second.local.outbox.get(entry.id)).toMatchObject({ status: "PENDING", idempotencyKey: entry.idempotencyKey });
    expect([...files.stored]).toEqual([entry.attachmentLocalUri]);
    await second.outbox.flush();
    expect(second.sent).toEqual([{ id: entry.id, key: entry.idempotencyKey, procedure: UPLOAD_PROCEDURE }]);
  });

  it("avisa a los suscriptores y da el progreso de la subida en curso", async () => {
    const local = createLocalDatabase(memoryDriver());
    const seen: number[] = [];
    let outboxRef: ReturnType<typeof createOutbox> | null = null;
    const outbox = createOutbox({
      table: local.outbox,
      files: memoryFiles(),
      random: (count) => new Uint8Array(randomBytes(count)),
      dispatch: async (_entry: OutboxEntry, progress) => {
        progress(0.5);
        seen.push(Object.values(outboxRef?.snapshot().progress ?? {})[0] ?? -1);
      },
    });
    outboxRef = outbox;
    const listener = jest.fn();
    outbox.subscribe(listener);
    await outbox.enqueue({
      householdId: "h1",
      procedure: UPLOAD_PROCEDURE,
      input: {},
      attachment: { uri: "file:///c.jpg", mimeType: "image/jpeg", name: "c.jpg", extension: "jpg" },
    });
    await outbox.flush();
    expect(seen).toEqual([0.5]);
    expect(outbox.snapshot().progress).toEqual({});
    expect(listener).toHaveBeenCalled();
  });
});

describe("RF-GAS-75 (CA2, ticket tras el gasto): orden y espera de una escritura", () => {
  const create = (outbox: ReturnType<typeof setup>["outbox"], id = "e1") =>
    outbox.enqueue({ householdId: "h1", procedure: "expenses.expenses.create", input: { householdId: "h1", id, description: "Súper", amountCents: 1425 } });

  it("el gasto y después su ticket salen en ese orden, una vez cada uno, aunque el primero falle de forma pasajera", async () => {
    const { outbox, sent, script, upload, advance } = setup();
    const expense = await create(outbox);
    const receipt = await upload("h1", "expenses.receipt");
    script.push(new TypeError("Network request failed"));
    await outbox.flush();
    // Sin conexión, el ticket NO adelanta al gasto: espera detrás.
    expect(sent.map((item) => item.id)).toEqual([expense.id]);
    advance(BASE_RETRY_DELAY_MS * 2);
    await outbox.flush();
    expect(sent.map((item) => item.id)).toEqual([expense.id, expense.id, receipt.id]);
    // La repetición del gasto lleva la MISMA clave: el servidor crea uno solo.
    expect(sent[0]?.key).toBe(sent[1]?.key);
  });

  it("marca `waited` en lo que tuvo que esperar (fallo pasajero o detrás de otra de su hogar) y no en lo que salió a la primera", async () => {
    const { outbox, sent, script, upload, advance, local } = setup();
    const expense = await create(outbox);
    const receipt = await upload("h1", "expenses.receipt");
    const other = await upload("h2", "expenses.receipt");
    expect(local.outbox.get(receipt.id)?.waited).toBe(false);
    // El sistema dice «conectado», pero el servidor no responde: el gasto falla y su ticket espera.
    script.push(new TypeError("Network request failed"));
    await outbox.flush();
    expect(local.outbox.get(expense.id)).toMatchObject({ waited: true, attempts: 1 });
    expect(local.outbox.get(receipt.id)).toMatchObject({ waited: true, attempts: 0 });
    // El de otro hogar salió a la primera.
    expect(sent.map((item) => item.id)).toEqual([expense.id, other.id]);
    advance(BASE_RETRY_DELAY_MS * 2);
    await outbox.flush();
    expect(local.outbox.list()).toEqual([]);
  });

  it("`waitFor` entrega la respuesta del servidor; una escritura detrás de otra bloqueada se avisa como pasajera", async () => {
    const local = createLocalDatabase(memoryDriver());
    const outbox = createOutbox({
      table: local.outbox,
      files: memoryFiles(),
      dispatch: async (entry) => {
        if (entry.procedure === "expenses.expenses.create") throw new TypeError("Network request failed");
        return { id: "att1" };
      },
      random: (count) => new Uint8Array(randomBytes(count)),
      now: () => NOW,
      onRevoked: () => undefined,
    });
    const attachment = { uri: "file:///cache/foto.jpg", mimeType: "image/jpeg", name: "foto.jpg", extension: "jpg" };
    const alone = await outbox.enqueue({ householdId: "h2", procedure: UPLOAD_PROCEDURE, input: { householdId: "h2" }, attachment });
    const waiting = outbox.waitFor(alone.id);
    await outbox.flush({ force: true });
    await expect(waiting).resolves.toEqual({ id: "att1" });

    await create(outbox);
    const behind = await outbox.enqueue({ householdId: "h1", procedure: UPLOAD_PROCEDURE, input: { householdId: "h1" }, attachment });
    const blocked = outbox.waitFor(behind.id);
    await outbox.flush({ force: true });
    await expect(blocked).rejects.toMatchObject({ reason: "transient", code: "QUEUED_BEHIND", status: 0 });
    // Sigue en la cola: no se pierde.
    expect(local.outbox.get(behind.id)?.status).toBe("PENDING");
  });

  it("`waitFor` de una escritura descartada o rechazada falla sin quedarse colgada", async () => {
    const { outbox, upload, script } = setup();
    const gone = await upload();
    const waitingGone = outbox.waitFor(gone.id);
    await outbox.discard(gone.id);
    await expect(waitingGone).rejects.toMatchObject({ reason: "discarded" });
    await expect(outbox.waitFor("no-existe")).rejects.toMatchObject({ reason: "discarded" });

    const rejected = await upload();
    const waitingRejected = outbox.waitFor(rejected.id);
    script.push(apiError(422, "ATTACHMENT_TYPE_NOT_ALLOWED"));
    await outbox.flush();
    await expect(waitingRejected).rejects.toMatchObject({ reason: "failed", code: "ATTACHMENT_TYPE_NOT_ALLOWED", status: 422 });
    await expect(outbox.waitFor(rejected.id)).rejects.toMatchObject({ reason: "failed" });
  });
});
