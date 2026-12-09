import { describe, expect, it } from "vitest";
import {
  canInviteWithRole,
  canRegister,
  canRejoin,
  evaluateInvite,
  INVITE_ROLES,
  isValidInviteExpiry,
  parseInviteToken,
} from "./invite-policy";
import { MEMBER_ROLES } from "./roles";

const NOW = new Date("2026-12-09T10:00:00.000Z");
const days = (count: number) => new Date(NOW.getTime() + count * 24 * 60 * 60 * 1000);
const TOKEN = "A".repeat(20) + "b_c-" + "9".repeat(19);

describe("canInviteWithRole", () => {
  it("RF-NUC-45 (clase MEMBER): un OWNER invita como MEMBER, LIMITED o ADMIN; un ADMIN, no como ADMIN; por debajo, nadie", () => {
    for (const role of INVITE_ROLES) expect(canInviteWithRole("OWNER", role), role).toBe(true);
    expect(canInviteWithRole("ADMIN", "MEMBER")).toBe(true);
    expect(canInviteWithRole("ADMIN", "LIMITED")).toBe(true);
    expect(canInviteWithRole("ADMIN", "ADMIN")).toBe(false);
    for (const actor of ["MEMBER", "LIMITED", "GUEST"] as const) {
      for (const role of INVITE_ROLES) expect(canInviteWithRole(actor, role), `${actor}/${role}`).toBe(false);
    }
  });

  it("RF-NUC-45 (clase MEMBER): ninguna invitación concede OWNER ni GUEST, ni un rol inventado, la cree quien la cree", () => {
    for (const actor of MEMBER_ROLES) {
      for (const role of ["OWNER", "GUEST", "ROOT", ""]) expect(canInviteWithRole(actor, role), `${actor}/${role}`).toBe(false);
    }
  });
});

describe("isValidInviteExpiry", () => {
  it("RF-NUC-45 (clase MEMBER): la caducidad es futura y como mucho a 30 días", () => {
    expect(isValidInviteExpiry(days(7), NOW)).toBe(true);
    expect(isValidInviteExpiry(days(30), NOW)).toBe(true);
    expect(isValidInviteExpiry(new Date(days(30).getTime() + 1), NOW)).toBe(false);
    expect(isValidInviteExpiry(NOW, NOW)).toBe(false);
    expect(isValidInviteExpiry(days(-1), NOW)).toBe(false);
    expect(isValidInviteExpiry(new Date("no es una fecha"), NOW)).toBe(false);
  });
});

describe("evaluateInvite", () => {
  const invite = { revokedAt: null, expiresAt: days(1), usedCount: 0, maxUses: 1 };

  it("RF-NUC-46: una invitación es VALID hasta que se revoca, caduca o se agota", () => {
    expect(evaluateInvite(invite, NOW)).toBe("VALID");
    expect(evaluateInvite({ ...invite, revokedAt: NOW }, NOW)).toBe("REVOKED");
    expect(evaluateInvite({ ...invite, expiresAt: NOW }, NOW)).toBe("EXPIRED");
    expect(evaluateInvite({ ...invite, usedCount: 1 }, NOW)).toBe("EXHAUSTED");
    expect(evaluateInvite({ ...invite, usedCount: 2, maxUses: 3 }, NOW)).toBe("VALID");
  });

  it("RF-NUC-47 (orden de los motivos): revocada pesa más que caducada, y caducada más que agotada", () => {
    expect(evaluateInvite({ revokedAt: NOW, expiresAt: days(-1), usedCount: 1, maxUses: 1 }, NOW)).toBe("REVOKED");
    expect(evaluateInvite({ revokedAt: null, expiresAt: days(-1), usedCount: 1, maxUses: 1 }, NOW)).toBe("EXPIRED");
  });
});

describe("parseInviteToken", () => {
  it("RF-NUC-23 («Tengo una invitación»): acepta el token o un enlace /i/{token} y descarta lo demás", () => {
    expect(parseInviteToken(TOKEN)).toBe(TOKEN);
    expect(parseInviteToken(`  https://casa.ejemplo.org/i/${TOKEN}\n`)).toBe(TOKEN);
    expect(parseInviteToken(`https://casa.ejemplo.org/sub/i/${TOKEN}?x=1`)).toBe(TOKEN);
    expect(parseInviteToken(`/i/${TOKEN}#a`)).toBe(TOKEN);
    expect(parseInviteToken(TOKEN.slice(1))).toBeNull();
    expect(parseInviteToken(`${TOKEN}A`)).toBeNull();
    expect(parseInviteToken(`https://casa.ejemplo.org/i/${TOKEN}extra`)).toBeNull();
    expect(parseInviteToken("https://casa.ejemplo.org/households")).toBeNull();
    expect(parseInviteToken("")).toBeNull();
  });
});

describe("canRegister", () => {
  it("RF-NUC-10: `invite` exige una invitación válida, `open` no exige nada y `closed` no deja a nadie", () => {
    expect(canRegister("invite", true)).toBe(true);
    expect(canRegister("invite", false)).toBe(false);
    expect(canRegister("open", false)).toBe(true);
    expect(canRegister("open", true)).toBe(true);
    expect(canRegister("closed", true)).toBe(false);
    expect(canRegister("closed", false)).toBe(false);
  });
});

describe("canRejoin", () => {
  it("RF-NUC-40: quien salió vuelve con cualquier invitación; un expulsado, solo con una creada después de su expulsión", () => {
    expect(canRejoin({ status: "LEFT", leftAt: NOW }, { createdAt: days(-5) })).toBe(true);
    expect(canRejoin({ status: "REMOVED", leftAt: NOW }, { createdAt: days(-5) })).toBe(false);
    expect(canRejoin({ status: "REMOVED", leftAt: NOW }, { createdAt: NOW })).toBe(false);
    expect(canRejoin({ status: "REMOVED", leftAt: NOW }, { createdAt: days(1) })).toBe(true);
    expect(canRejoin({ status: "REMOVED", leftAt: null }, { createdAt: days(1) })).toBe(false);
  });
});
