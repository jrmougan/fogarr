-- Cuenta, sesiones y ciclo de vida del hogar (docs/spec/01-nucleo.md, RF-NUC-14, 28, 33 y 141;
-- docs/cambios/2026-12-20-cuenta-y-ciclo-de-vida-del-hogar.md).

-- Última actividad de la sesión, con unos minutos de retraso. `updatedAt` no sirve: solo cambia
-- cuando la sesión se alarga, una vez al día. NULL: sin anotar todavía.
ALTER TABLE "core_session" ADD COLUMN "lastSeenAt" TIMESTAMPTZ(3);

-- Clave de API que solo lee (RF-NUC-141).
ALTER TABLE "core_api_key" ADD COLUMN "readOnly" BOOLEAN NOT NULL DEFAULT false;

-- Un enlace que vincula a un miembro sin cuenta es de un solo uso y nunca da más que MEMBER.
ALTER TABLE "core_household_invite" ADD CONSTRAINT "core_household_invite_claim_check"
    CHECK ("claimMemberId" IS NULL OR ("maxUses" = 1 AND "role" IN ('MEMBER', 'LIMITED')));

-- core_household_removal
-- Hogares ya borrados cuyos FICHEROS faltan por borrar del disco. La fila nace en la misma
-- transacción que borra el hogar, así que no se pierde aunque el proceso muera, y desaparece cuando
-- no queda nada. Global: la columna no se llama `householdId` porque ya no hay hogar.
CREATE TABLE "core_household_removal" (
    "removedHouseholdId" TEXT NOT NULL,
    "removedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "core_household_removal_pkey" PRIMARY KEY ("removedHouseholdId")
);
