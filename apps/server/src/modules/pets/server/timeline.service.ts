import { sql } from "kysely";
import { TIMELINE_KINDS, type TimelineKind } from "@fogarr/module-pets/domain/enums";
import type { TimelineItem } from "@fogarr/module-pets/domain/types";
import { DEFAULT_PAGE_LIMIT, type PageQuery } from "@fogarr/core/contract";
import { entityRefKey } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { listForMany } from "@/core/attachments";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { contactRefs, readPet, refOf } from "./common";
import type { In, Out } from "./contract-types";
import { invalid } from "./errors";
import { PATHS } from "./resolvers";

// Cartilla de una mascota (RF-MAS-22). Primero, qué entradas tocan en la página: una unión de las cuatro
// tablas con solo su fecha, ordenada y cortada en PostgreSQL. Después, los datos de esas, con una lectura
// por tipo. El orden es (fecha, alta, id): estable aunque se apunten cosas entre dos páginas.

function keysOf(db: TenantDb, petId: string, kind: TimelineKind) {
  const as = sql.lit<string>(kind).as("kind");
  switch (kind) {
    case "VACCINATION":
      return db.selectFrom("pets_vaccination").select(["id", "administeredOn as date", "createdAt", as]).where("petId", "=", petId);
    case "DEWORMING":
      return db.selectFrom("pets_deworming").select(["id", "administeredOn as date", "createdAt", as]).where("petId", "=", petId);
    case "VISIT":
      return db.selectFrom("pets_vet_visit").select(["id", "visitDate as date", "createdAt", as]).where("petId", "=", petId);
    // Un tratamiento, el día en que empieza.
    case "MEDICATION":
      return db.selectFrom("pets_medication").select(["id", "startDate as date", "createdAt", as]).where("petId", "=", petId);
  }
}

interface Key {
  id: string;
  kind: string;
  date: PlainDate;
  createdAt: Date;
}

/** Cursor por valor, no por fila: vale aunque se borre la última entrada de la página anterior. */
const cursorOf = ({ date, createdAt, id }: Key) => `${date}_${createdAt.getTime()}_${id}`;
function parseCursor(value: string | undefined): Omit<Key, "kind"> | null {
  if (value === undefined) return null;
  const match = /^(\d{4}-\d{2}-\d{2})_(\d{1,15})_([A-Za-z0-9_-]+)$/.exec(value);
  if (!match || Number.isNaN(Date.parse(match[1] as string))) throw invalid("cursor", "Cursor no válido");
  return { date: match[1] as PlainDate, createdAt: new Date(Number(match[2])), id: match[3] as string };
}

function parseKinds(value: string | undefined): readonly TimelineKind[] {
  if (value === undefined) return TIMELINE_KINDS;
  const kinds = [...new Set(value.split(",").map((kind) => kind.trim()))];
  if (!kinds.every((kind): kind is TimelineKind => (TIMELINE_KINDS as readonly string[]).includes(kind))) throw invalid("kinds", "Tipo de entrada desconocido");
  return kinds;
}

async function pageKeys(db: TenantDb, petId: string, kinds: readonly TimelineKind[], cursor: Omit<Key, "kind"> | null, limit: number): Promise<Key[]> {
  const [first, ...rest] = kinds.map((kind) => keysOf(db, petId, kind));
  if (!first) return [];
  let query = db.selectFrom(rest.reduce((all, next) => all.unionAll(next), first).as("entry")).select(["entry.id", "entry.kind", "entry.date", "entry.createdAt"]);
  if (cursor) {
    query = query.where((eb) =>
      eb.or([
        eb("entry.date", "<", cursor.date),
        eb.and([eb("entry.date", "=", cursor.date), eb("entry.createdAt", "<", cursor.createdAt)]),
        eb.and([eb("entry.date", "=", cursor.date), eb("entry.createdAt", "=", cursor.createdAt), eb("entry.id", "<", cursor.id)]),
      ]),
    );
  }
  return query.orderBy("entry.date", "desc").orderBy("entry.createdAt", "desc").orderBy("entry.id", "desc").limit(limit).execute();
}

type Entry = Omit<TimelineItem, "kind" | "date" | "attachmentCount">;

/** Lo que se enseña de cada entrada de un tipo. */
async function entriesOf(ctx: HouseholdContext, petId: string, kind: TimelineKind, ids: string[], t: Translate): Promise<Entry[]> {
  const { db } = ctx;
  switch (kind) {
    case "VACCINATION": {
      const rows = await db.selectFrom("pets_vaccination").select(["id", "name", "productName"]).where("id", "in", ids).execute();
      return rows.map((row) => ({ id: row.id, title: row.name, subtitle: row.productName, status: null, path: PATHS.vaccination(petId, row.id) }));
    }
    case "DEWORMING": {
      const rows = await db.selectFrom("pets_deworming").select(["id", "type", "productName"]).where("id", "in", ids).execute();
      return rows.map((row) => ({ id: row.id, title: t(`pets.dewormingTitle.${row.type}`), subtitle: row.productName, status: null, path: PATHS.deworming(petId, row.id) }));
    }
    case "VISIT": {
      const rows = await db.selectFrom("pets_vet_visit").select(["id", "reason", "status", "contactId", "vetName"]).where("id", "in", ids).execute();
      const contact = await contactRefs(ctx, rows.map((row) => row.contactId));
      return rows.map((row) => ({ id: row.id, title: t(`pets.visitReason.${row.reason}`), subtitle: contact(row.contactId)?.name ?? row.vetName, status: row.status, path: PATHS.vetVisit(petId, row.id) }));
    }
    case "MEDICATION": {
      const rows = await db.selectFrom("pets_medication").select(["id", "name", "dose", "status"]).where("id", "in", ids).execute();
      return rows.map((row) => ({ id: row.id, title: row.name, subtitle: row.dose, status: row.status, path: PATHS.medication(petId, row.id) }));
    }
  }
}

/** Los dos tipos con adjuntos. */
const ATTACHABLE = { VACCINATION: "vaccination", VISIT: "vetVisit" } as const;
const attachableRef = (kind: string, id: string) => (kind === "VACCINATION" || kind === "VISIT" ? refOf(ATTACHABLE[kind], id) : null);

export async function listTimeline(ctx: HouseholdContext, input: In["pets"]["timeline"] & PageQuery, t: Translate): Promise<Out["pets"]["timeline"]> {
  requirePermission(ctx, "pets.health.read");
  const kinds = parseKinds(input.kinds);
  const cursor = parseCursor(input.cursor);
  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  const { id: petId } = await readPet(ctx, input.petId);
  const keys = await pageKeys(ctx.db, petId, kinds, cursor, limit + 1);
  const page = keys.slice(0, limit);
  const [found, attachments] = await Promise.all([
    Promise.all(
      kinds.map(async (kind) => {
        const ids = page.filter((key) => key.kind === kind).map((key) => key.id);
        return [kind, new Map((ids.length === 0 ? [] : await entriesOf(ctx, petId, kind, ids, t)).map((entry) => [entry.id, entry]))] as const;
      }),
    ),
    listForMany(ctx, page.flatMap(({ kind, id }) => attachableRef(kind, id) ?? [])),
  ]);
  const byKind = new Map<string, Map<string, Entry>>(found);
  const last = page.at(-1);
  return {
    // Lo que se borre entre las dos lecturas no sale.
    items: page.flatMap(({ kind, id, date }): TimelineItem[] => {
      const entry = byKind.get(kind)?.get(id);
      const ref = attachableRef(kind, id);
      return entry ? [{ kind: kind as TimelineKind, date, ...entry, attachmentCount: ref === null ? 0 : (attachments.get(entityRefKey(ref))?.length ?? 0) }] : [];
    }),
    nextCursor: keys.length > limit && last ? cursorOf(last) : null,
  };
}
