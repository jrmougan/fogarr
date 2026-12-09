// API pública de `@/core/invites`: invitaciones de un hogar (docs/spec/01-nucleo.md,
// apartado 3.5). El lado de quien invita va con contexto de hogar; el de quien llega con el
// enlace (vista previa y canje), sin él.
export { claimInvite, previewInvite, resolveInvite, type ClaimInviteOptions, type InviteRequestOptions, type ResolvedInvite } from "./claim.service";
export { createInvite, listInvites, revokeInvite } from "./invites.service";
