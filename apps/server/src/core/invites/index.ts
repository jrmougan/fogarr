// API pública de `@/core/invites`: invitaciones de un hogar (docs/spec/01-nucleo.md,
// apartado 3.5). El lado de quien invita va con contexto de hogar; el de quien llega con el
// enlace (vista previa, canje y registro con invitación), sin él.
export {
  admitMember,
  assertHouseholdHasRoom,
  assertInviteUsable,
  claimInvite,
  openInviteAdmission,
  previewInvite,
  resolveInvite,
  type ClaimInviteOptions,
  type InviteAdmission,
  type InviteRequestOptions,
  type ResolvedInvite,
} from "./claim.service";
export { createInvite, listInvites, revokeInvite, revokeUserInvites } from "./invites.service";
