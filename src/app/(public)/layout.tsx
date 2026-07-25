import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { BrandLogo } from "@/components/brand-logo";

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations("nav");
  return (
    <main className="min-h-screen flex flex-col min-w-0">
      {children}
      {/* Visitors land here from shared links with no other product branding
          on the page — this badge is the only thing identifying the app. */}
      <footer className="mt-auto py-5 flex items-center justify-center">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <BrandLogo className="h-4 w-auto" />
          {t("madeWith")}
        </Link>
      </footer>
    </main>
  );
}
