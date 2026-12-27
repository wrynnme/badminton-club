/**
 * "Try again" has to ask the server again. reset() on its own replays the failed
 * payload the browser already holds, so the screen would never recover.
 */
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import th from "../../../messages/th/errors.json";

type ButtonProps = { onClick?: (event: object) => void; children?: ReactNode };

const seen = vi.hoisted(() => ({ buttons: [] as ButtonProps[], calls: [] as string[] }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => seen.calls.push("refresh") }),
}));
// Server rendering has no transitions; run the callback in place and mark its bounds.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useTransition: () => [
    false,
    (run: () => void) => {
      seen.calls.push("transition start");
      run();
      seen.calls.push("transition end");
    },
  ],
}));
// Keeps the props of every button drawn, so a test can press one without a DOM.
vi.mock("@/components/ui/button", async (original) => ({
  ...(await original<typeof import("@/components/ui/button")>()),
  Button: (props: ButtonProps) => {
    seen.buttons.push(props);
    return createElement("button", null, props.children);
  },
}));

import { RouteError } from "@/components/route-error";
import GlobalError from "@/app/global-error";

const reset = () => {
  seen.calls.push("reset");
};

function pressRetry(page: ReactElement) {
  renderToStaticMarkup(page);
  const retry = seen.buttons.find((b) => [b.children].flat().includes(th.retry));
  if (!retry?.onClick) throw new Error("no retry button with a click handler");
  retry.onClick({});
}

beforeEach(() => {
  seen.buttons.length = 0;
  seen.calls.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("page error: refetches from the server and resets, both inside one transition", () => {
  pressRetry(
    createElement(NextIntlClientProvider, {
      locale: "th",
      timeZone: "Asia/Bangkok",
      messages: { errors: th },
      children: createElement(RouteError, { reset }),
    }),
  );

  expect(seen.calls.at(0)).toBe("transition start");
  expect(seen.calls.at(-1)).toBe("transition end");
  expect(seen.calls.slice(1, -1).sort()).toEqual(["refresh", "reset"]);
});

it("global error: reloads the whole document", () => {
  const reload = vi.fn();
  vi.stubGlobal("window", { location: { reload } });

  pressRetry(createElement(GlobalError, { error: new Error("x"), reset }));

  expect(reload).toHaveBeenCalledTimes(1);
});
