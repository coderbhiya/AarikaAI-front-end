import type { Metadata } from "next";
import UpdatesFaq from "@/views/UpdatesFaq";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";

export const metadata: Metadata = {
  title: "Updates and FAQ | Aarika.AI",
  description: "What's new in Aarika.AI, and answers to common questions about jobs, resumes, mock tests and plans.",
  alternates: { canonical: "/updates-faq" },
};

export default function Page() {
  return (
    <ProtectedRoute>
      <UpdatesFaq />
    </ProtectedRoute>
  );
}
