import type { Metadata } from "next";
import Register from "@/views/Register";

export const metadata: Metadata = {
  title: "Create your free account | Aarika.AI",
  description: "Create a free Aarika.AI account for matched jobs in India, an ATS-ready resume, mock tests and an AI career plan.",
  alternates: { canonical: "/register" },
};

export default function Page() {
  return <Register />;
}
