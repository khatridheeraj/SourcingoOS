import Link from "next/link";

import { fixFor } from "@/lib/blocker-fix";

export { fixFor };

// A blocker that names something missing elsewhere comes with a link straight to where it is fixed.
export function ErrorFix({ error, orderId, factoryId, className }: { error: string; orderId: string; factoryId?: string; className?: string }) {
  const fix = fixFor(error, orderId, factoryId);
  return (
    <p className={className ?? "text-[13px] font-semibold text-bad"} role="alert">
      {error}
      {fix && <>{" "}<Link href={fix.href} className="link">{fix.label}</Link></>}
    </p>
  );
}
