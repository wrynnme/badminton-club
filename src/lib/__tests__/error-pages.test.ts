/** The outage screens: right words in both languages, and nothing internal on show. */
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en/errors.json";
import th from "../../../messages/th/errors.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import RootError from "@/app/error";
import AppError from "@/app/(app)/error";
import GlobalError from "@/app/global-error";

type ErrorPage = ComponentType<{ error: Error & { digest?: string }; reset: () => void }>;

const leaky = Object.assign(new Error('relation "club_series" does not exist'), {
  digest: "DIGEST123",
  stack: "Error: at fetchMySessionRows (my-sessions.server.ts:53)",
});

function render(Page: ErrorPage, locale: "th" | "en") {
  const page = createElement(Page, { error: leaky, reset: () => {} });
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale,
      timeZone: "Asia/Bangkok",
      messages: { errors: locale === "th" ? th : en },
      children: page,
    }),
  );
}

const segmentPages: [string, ErrorPage][] = [
  ["app/error", RootError],
  ["app/(app)/error", AppError],
];

describe.each(segmentPages)("%s", (_name, Page) => {
  it.each([
    ["th", th],
    ["en", en],
  ] as const)("says what happened in %s and offers retry + home", (locale, text) => {
    const html = render(Page, locale);
    expect(html).toContain(text.title);
    expect(html).toContain(text.description);
    expect(html).toContain(text.retry);
    expect(html).toContain(text.home);
    expect(html).toContain('href="/"');
  });
});

describe("app/global-error", () => {
  it("is a whole document of its own, in the default language, with no providers", () => {
    const html = renderToStaticMarkup(createElement(GlobalError, { error: leaky, reset: () => {} }));
    expect(html).toMatch(/^<html[^>]* lang="th"/);
    expect(html).toContain("<body");
    expect(html).toContain(th.title);
    expect(html).toContain(th.retry);
    expect(html).toContain('href="/"');
  });
});

describe("no error screen shows internals", () => {
  it.each([...segmentPages, ["app/global-error", GlobalError] as [string, ErrorPage]])("%s", (_name, Page) => {
    const html = render(Page, "th");
    for (const secret of ["club_series", "fetchMySessionRows", "DIGEST123"]) {
      expect(html).not.toContain(secret);
    }
  });
});
