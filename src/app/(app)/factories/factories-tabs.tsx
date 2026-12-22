import Link from "next/link";

// Factories has five views: what each factory is making, new factories on their way to a first PO, styles open for
// factory quotes, quality by factory, and the list.
export function FactoriesTabs({ at, count }: { at: "work" | "onboarding" | "market" | "quality" | "list"; count?: number }) {
  return (
    <nav className="seg page-tabs" aria-label="Factories">
      <Link href="/factories" aria-current={at === "work" ? "page" : undefined}>Work</Link>
      <Link href="/factories/onboarding" aria-current={at === "onboarding" ? "page" : undefined}>Onboarding</Link>
      <Link href="/factories/market" aria-current={at === "market" ? "page" : undefined}>Quotes</Link>
      <Link href="/factories/quality" aria-current={at === "quality" ? "page" : undefined}>Quality</Link>
      <Link href="/factories?view=list" aria-current={at === "list" ? "page" : undefined}>Factory list{count != null && <span>{count}</span>}</Link>
    </nav>
  );
}
