import type { ReactNode } from "react";
import { cn } from "./cn";

export function Card({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-card border border-border bg-surface p-4", className)}>
      {title ? <h2 className="mb-3 text-base font-semibold">{title}</h2> : null}
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}
