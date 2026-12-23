import type { AccountRemovalCheck, AccountRemoveInput } from "@fogarr/core/contract";
import type { IdentityCall } from "@/core/identity";

export async function checkAccountRemoval(_call: IdentityCall): Promise<AccountRemovalCheck> {
  throw new Error("pendiente");
}
/** `anonymousName`: «Antiguo miembro», ya traducido. */
export async function removeAccount(_call: IdentityCall, _input: AccountRemoveInput, _options: { anonymousName: string }): Promise<{ removed: true }> {
  throw new Error("pendiente");
}
