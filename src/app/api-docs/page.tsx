import type { Metadata } from "next";
import ApiDocs from "@/views/ApiDocs";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";

export const metadata: Metadata = {
  title: "API docs | Aarika.AI",
  description: "Reference for the Aarika.AI API: endpoints, requests and responses.",
  alternates: { canonical: "/api-docs" },
};

export default function Page() {
  return (
    <ProtectedRoute>
      <ApiDocs />
    </ProtectedRoute>
  );
}
