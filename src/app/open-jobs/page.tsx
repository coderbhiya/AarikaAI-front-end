import type { Metadata } from "next";
import { Suspense } from "react";
import OpenJobs from "@/views/OpenJobs";

export const metadata: Metadata = {
  title: "Open jobs in India | Aarika.AI",
  description: "Browse current job openings across India from company career pages. Search by role and city, and apply with a resume tailored to the job.",
  alternates: { canonical: "/open-jobs" },
};

export default function Page() {
  return (
    <Suspense fallback={<div>Loading jobs...</div>}>
      <OpenJobs />
    </Suspense>
  );
}
