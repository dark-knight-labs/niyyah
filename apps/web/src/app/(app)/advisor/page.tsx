"use client";

import Link from "next/link";
import { AdvisorPanel } from "@/components/planner/advisor-panel";
import { Notice, PageTitle, Spinner } from "@/components/planner/page-title";
import { usePlanner } from "@/hooks/use-planner";

/**
 * Advisor, its own tab (B-167): ask about the plan and approve or reject its proposals, full width. An approved change reloads the
 * planner data here, so Plan shows it on the next visit. Without the advisor plugin the page says so instead of staying blank.
 */
export default function AdvisorPage() {
  const { loading, owner, reload } = usePlanner();
  if (loading) return <Spinner />;
  if (!owner) return <Notice>Sign in to use the advisor.</Notice>;
  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="advisor-page">
      <PageTitle eyebrow="Ask · review · approve" title="Ask about your plan"
        sub={<>Proposals change your plan only when you approve them. <Link href="/plan" className="text-[var(--accent)] hover:underline">← Back to Plan</Link></>} />
      <AdvisorPanel onApplied={reload}
        fallback={<Notice>The advisor plugin is not installed or is switched off on this server.</Notice>} />
    </div>
  );
}
