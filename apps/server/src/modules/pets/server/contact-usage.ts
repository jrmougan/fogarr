import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import type { ContactUsageProvider } from "@/core/kernel";
import { refOf } from "./common";

// Qué registros usan un contacto (RF-MAS-62, RF-NUC-166). Aquí no se mira el permiso: el núcleo resuelve
// cada referencia con el suyo.

const pets = (db: TenantDb, contactId: string) => db.selectFrom("pets_pet").where("primaryVetContactId", "=", contactId);
const visits = (db: TenantDb, contactId: string) => db.selectFrom("pets_vet_visit").where("contactId", "=", contactId);
const vaccinations = (db: TenantDb, contactId: string) => db.selectFrom("pets_vaccination").where("contactId", "=", contactId);
const dewormings = (db: TenantDb, contactId: string) => db.selectFrom("pets_deworming").where("contactId", "=", contactId);
const policies = (db: TenantDb, contactId: string) => db.selectFrom("pets_insurance_policy").where("insurerContactId", "=", contactId);
const supplies = (db: TenantDb, contactId: string) => db.selectFrom("pets_supply").where("shopContactId", "=", contactId);
const services = (db: TenantDb, contactId: string) => db.selectFrom("pets_service_record").where("contactId", "=", contactId);

export const petsContactUsage: ContactUsageProvider = {
  async count({ db }, contactId) {
    const counts = await Promise.all([
      pets(db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      visits(db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      vaccinations(db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      dewormings(db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      policies(db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      supplies(db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
      services(db, contactId).select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirstOrThrow(),
    ]);
    return counts.reduce((sum, row) => sum + row.count, 0);
  },
  async list({ db }, contactId, { limit }) {
    const [ofPets, ofPolicies, ofSupplies, ofVisits, ofVaccinations, ofDewormings, ofServices] = await Promise.all([
      pets(db, contactId).select("id").orderBy("name").orderBy("id").limit(limit).execute(),
      policies(db, contactId).select("id").orderBy("insurerName").orderBy("id").limit(limit).execute(),
      supplies(db, contactId).select("id").orderBy("name").orderBy("id").limit(limit).execute(),
      visits(db, contactId).select("id").orderBy("visitDate", "desc").orderBy("id", "desc").limit(limit).execute(),
      vaccinations(db, contactId).select("id").orderBy("administeredOn", "desc").orderBy("id", "desc").limit(limit).execute(),
      dewormings(db, contactId).select("id").orderBy("administeredOn", "desc").orderBy("id", "desc").limit(limit).execute(),
      services(db, contactId).select("id").orderBy("startDate", "desc").orderBy("id", "desc").limit(limit).execute(),
    ]);
    const refs: EntityRef[] = [
      ...ofPets.map((row) => refOf("pet", row.id)),
      ...ofPolicies.map((row) => refOf("insurancePolicy", row.id)),
      ...ofSupplies.map((row) => refOf("supply", row.id)),
      ...ofVisits.map((row) => refOf("vetVisit", row.id)),
      ...ofVaccinations.map((row) => refOf("vaccination", row.id)),
      ...ofDewormings.map((row) => refOf("deworming", row.id)),
      ...ofServices.map((row) => refOf("serviceRecord", row.id)),
    ];
    return refs.slice(0, limit);
  },
};
