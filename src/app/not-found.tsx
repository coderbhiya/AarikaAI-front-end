import type { Metadata } from "next";
import NotFound from "@/views/NotFound";

export const metadata: Metadata = { title: "Page not found | Aarika.AI", robots: { index: false } };

export default function NotFoundPage() {
  return <NotFound />;
}
