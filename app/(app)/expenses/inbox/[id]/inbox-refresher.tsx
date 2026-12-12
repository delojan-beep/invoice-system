"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// While an item is being read, reloads the page every few seconds so the review form appears
// by itself. Stops on its own once the item is no longer reading (this component unmounts),
// and after a few minutes, when cron takes over. No animation, so reduced motion needs nothing.
const EVERY_MS = 4000;
const MAX_CHECKS = 90;

export function InboxRefresher() {
  const router = useRouter();

  useEffect(() => {
    let checks = 0;
    const timer = window.setInterval(() => {
      checks += 1;
      if (checks > MAX_CHECKS) {
        window.clearInterval(timer);
        return;
      }
      router.refresh();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [router]);

  return null;
}
