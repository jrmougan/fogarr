-- Invitaciones: el rol que concede una invitación, garantizado también por la base de datos
-- (docs/spec/01-nucleo.md, apartado 4.2, `core_household_invite.role`). `0001_init.sql` lo
-- dejó solo como comentario; una migración ya aplicada no se edita.
--
-- CHECK: una invitación NUNCA concede OWNER, y concede GUEST si y solo si es de clase GUEST
-- (la clase GUEST sigue reservada: docs/decisiones/0008-decisiones-de-alcance.md, punto 4).
-- No crea tablas: la política RLS de `core_household_invite` ya está en `0002_household_rls.sql`.
ALTER TABLE "core_household_invite"
    ADD CONSTRAINT "core_household_invite_role_check"
    CHECK ("role" <> 'OWNER' AND (("kind" = 'GUEST') = ("role" = 'GUEST')));
