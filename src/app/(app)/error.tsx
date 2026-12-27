"use client";

import { RouteError } from "@/components/route-error";

/** Sits below `(app)/layout.tsx`, so the site header and menu stay usable. */
export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError reset={reset} />;
}
