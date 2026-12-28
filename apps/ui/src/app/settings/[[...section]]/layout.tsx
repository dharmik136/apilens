import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { accountSection } from "@/lib/account-settings";

// An unknown or nested section is a 404, checked here and not only in the page: `loading.tsx` starts
// the response with a 200 before the page runs, and this layout renders outside it.
export default async function AccountSectionLayout({ children, params }: { children: ReactNode; params: Promise<{ section?: string[] }> }) {
  if (!accountSection((await params).section)) notFound();
  return children;
}
