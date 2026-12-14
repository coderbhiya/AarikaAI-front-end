import type { Metadata } from "next";
import Reviews from "@/views/Reviews";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";

export const metadata: Metadata = {
  title: "Reviews | Aarika.AI",
  description: "What students, job seekers and professionals say about using Aarika.AI.",
  alternates: { canonical: "/reviews" },
};

export default function Page() {
  return (
    <ProtectedRoute>
      <Reviews />
    </ProtectedRoute>
  );
}
