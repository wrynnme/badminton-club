"use client";

import { RouteError } from "@/components/route-error";

/** Any page or nested layout without a closer boundary (public pages, a failing `(app)` layout). */
export default function RootError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError reset={reset} />;
}
