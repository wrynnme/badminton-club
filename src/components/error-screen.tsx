import type { ReactNode } from "react";
import { CloudOff } from "lucide-react";

/** Layout shared by every outage screen. Text only: never the error itself. */
export function ErrorScreen({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions: ReactNode;
}) {
  return (
    <div
      role="alert"
      className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-4 px-4 py-16 text-center"
    >
      <CloudOff aria-hidden className="h-12 w-12 text-muted-foreground opacity-60" />
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="text-muted-foreground">{description}</p>
      <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div>
    </div>
  );
}
