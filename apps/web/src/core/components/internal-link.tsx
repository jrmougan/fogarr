import { useRouter } from "@tanstack/react-router";
import type { ComponentProps, MouseEvent } from "react";

/**
 * Enlace a una ruta de la propia web que compone el servidor (`/h/{id}/…`): se abre sin
 * recargar la página, salvo que se pida en otra pestaña.
 */
export function InternalLink({ href, children, ...props }: Omit<ComponentProps<"a">, "onClick" | "href"> & { href: string }) {
  const router = useRouter();
  function open(event: MouseEvent<HTMLAnchorElement>): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    router.history.push(href);
  }
  return (
    <a {...props} href={href} onClick={open}>
      {children}
    </a>
  );
}
