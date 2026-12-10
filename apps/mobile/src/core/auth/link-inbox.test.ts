import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { buildPairQrContent, buildPairReturnUrl } from "@fogarr/core/kernel";
import { pairLinkInbox, redirectSystemPath, resetPairLinkInbox } from "./link-inbox";

const STATE = "s".repeat(43);
const CODE = "c".repeat(43);

afterEach(() => resetPairLinkInbox());

describe("RF-NUC-153: enlaces fogarr://pair que abre el sistema", () => {
  it("la vuelta del flujo A va al emparejamiento en curso y no entra en la navegación", () => {
    const handler = jest.fn<(link: string) => void>();
    pairLinkInbox.setReturnHandler(handler);
    const link = buildPairReturnUrl(CODE, STATE);
    expect(redirectSystemPath({ path: link, initial: false })).toBeNull();
    expect(redirectSystemPath({ path: link, initial: true })).toBe("/");
    expect(handler).toHaveBeenCalledWith(link);
    // También si el enrutador entrega solo la ruta.
    expect(redirectSystemPath({ path: `/pair?code=${CODE}&state=${STATE}`, initial: false })).toBeNull();
    expect(handler).toHaveBeenLastCalledWith(link);
  });

  it("sin emparejamiento en curso la vuelta se ignora", () => {
    expect(redirectSystemPath({ path: buildPairReturnUrl(CODE, STATE), initial: true })).toBe("/");
  });

  it("un fogarr://pair mal formado no llega a ninguna pantalla", () => {
    const handler = jest.fn<(link: string) => void>();
    pairLinkInbox.setReturnHandler(handler);
    expect(redirectSystemPath({ path: "fogarr://pair?code=x", initial: false })).toBeNull();
    expect(redirectSystemPath({ path: "fogarr://pair", initial: true })).toBe("/");
    expect(handler).not.toHaveBeenCalled();
  });

  it("los demás enlaces pasan sin cambios", () => {
    expect(redirectSystemPath({ path: "fogarr://h/abc/lists", initial: false })).toBe("fogarr://h/abc/lists");
    expect(redirectSystemPath({ path: "/h/abc", initial: true })).toBe("/h/abc");
  });
});

describe("RF-NUC-154: QR abierto por el sistema", () => {
  const qr = buildPairQrContent("https://casa.ejemplo.org", "ABCD2345");

  it("sin emparejar, lo guarda (sin parámetros en la ruta) para pedir confirmación en /pair", () => {
    pairLinkInbox.setAcceptQr(true);
    const listener = jest.fn<() => void>();
    pairLinkInbox.subscribe(listener);
    expect(redirectSystemPath({ path: qr, initial: false })).toBe("/pair");
    expect(pairLinkInbox.peekQr()).toEqual({ kind: "qr", server: "https://casa.ejemplo.org", code: "ABCD2345", insecureLocal: false });
    expect(listener).toHaveBeenCalled();
    pairLinkInbox.clearQr();
    expect(pairLinkInbox.peekQr()).toBeNull();
  });

  it("con la aplicación ya emparejada se ignora", () => {
    pairLinkInbox.setAcceptQr(false);
    expect(redirectSystemPath({ path: qr, initial: false })).toBeNull();
    expect(pairLinkInbox.peekQr()).toBeNull();
  });

  it("emparejar descarta un QR que estuviera pendiente", () => {
    pairLinkInbox.setAcceptQr(true);
    redirectSystemPath({ path: qr, initial: false });
    pairLinkInbox.setAcceptQr(false);
    expect(pairLinkInbox.peekQr()).toBeNull();
  });
});
