"use client";

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "./toast";

// A page someone's role can't open sends them here with ?denied=1: say so once, instead of landing on another page
// with no word why, and take the mark off the address so a reload or Back doesn't say it again.
let saidAt = 0;

export function DeniedNote() {
  const denied = useSearchParams().get("denied");
  const path = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (!denied) return;
    const say = Date.now() - saidAt > 2000;
    saidAt = Date.now();
    // A moment's wait so the toaster, mounted beside this, is listening.
    if (say) setTimeout(() => toast("That page isn't open to your role. Ask the owner if you need it.", "warn"), 300);
    const q = new URLSearchParams(window.location.search);
    q.delete("denied");
    router.replace(path + (q.size ? `?${q}` : "") + window.location.hash, { scroll: false });
  }, [denied, path, router]);
  return null;
}
