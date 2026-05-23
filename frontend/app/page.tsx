"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function HomePage() {
  const router = useRouter();
  useEffect(() => { router.replace("/trade"); }, [router]);
  return (
    <div className="flex items-center justify-center h-screen">
      <div className="text-text-tertiary text-sm font-mono">Loading...</div>
    </div>
  );
}
