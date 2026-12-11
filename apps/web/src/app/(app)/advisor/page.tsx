"use client";

import Link from "next/link";
import { AdvisorPanel } from "@/components/planner/advisor-panel";
import { Notice, PageTitle, Spinner } from "@/components/planner/page-title";
import { useAdvisor } from "@/hooks/use-advisor";
import { usePlanner } from "@/hooks/use-planner";
import type { AdvisorState } from "@/lib/advisor";

/**
 * Advisor, its own tab (B-167): ask about the plan and approve or reject its proposals, full width. An approved change reloads the
 * planner data here, so Plan shows it on the next visit. Without the advisor plugin (PO-8) the page explains what it does and how to
 * turn it on; the nav hides the tab then, but /advisor and "g i" still land here.
 */
export default function AdvisorPage() {
  const { loading, owner, reload } = usePlanner();
  const advisor = useAdvisor(null);
  if (loading) return <Spinner />;
  if (!owner) return <Notice>Sign in to use the advisor.</Notice>;
  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="advisor-page">
      <PageTitle eyebrow="Ask · review · approve" title="Ask about your plan"
        sub={<>Proposals change your plan only when you approve them. <Link href="/plan" className="text-[var(--accent)] hover:underline">← Back to Plan</Link></>} />
      <AdvisorPanel onApplied={reload} fallback={<AdvisorOff state={advisor.state === "pending" || advisor.state === "on" ? "unknown" : advisor.state} />} />
    </div>
  );
}

const WHY: Record<Exclude<AdvisorState, "on">, string> = {
  missing: "This server does not run the advisor plugin.",
  denied: "The advisor runs on this server, but not for your account.",
  unknown: "The advisor did not answer just now. It may be restarting; try again in a minute.",
};

/** The off-state: what Advisor is, why it is off here, and how to turn it on. Calm, never an error. */
function AdvisorOff({ state }: { state: Exclude<AdvisorState, "on"> }) {
  return (
    <section aria-label="Turned off: what it does and how to turn it on" data-testid="advisor-off" data-advisor-state={state}
      className="mt-2 grid gap-5 border border-[var(--border)] bg-[var(--surface)] p-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:p-6">
      <div className="min-w-0">
        <p className="eyebrow">Advisor is off</p>
        <h2 className="mt-1 font-serif text-[1.375rem] leading-tight">{WHY[state]}</h2>
        <p className="mt-3 max-w-[60ch] text-small text-[var(--muted-foreground)]">
          Advisor reads your plan, your week and your log, answers questions about them (“What slipped this week?”, “What should
          Monday hold?”) and proposes changes: a note, a checkpoint, a task. Nothing changes until you approve it here.
        </p>
      </div>
      <div className="min-w-0 border-t border-[var(--border)] pt-4 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
        <p className="mono text-[var(--muted-foreground)]">How to turn it on</p>
        <ol className="mt-2 grid list-decimal gap-1.5 pl-5 text-small">
          <li>Install the advisor plugin on the API server: a package with a <code className="font-mono text-[0.9em]">niyyah.plugins</code> entry point, or listed in the <code className="font-mono text-[0.9em]">PLUGINS</code> setting.</li>
          <li>Allow your account in the plugin&apos;s settings (its allow-list of user ids).</li>
          <li>Restart the API, then reload this page: the Advisor tab comes back in the top bar.</li>
        </ol>
        {state === "unknown" && (
          <button type="button" onClick={() => window.location.reload()} className="mono mt-4 min-h-8 border border-[var(--control-border)] px-3 hover:bg-[var(--muted)]">Try again</button>
        )}
      </div>
    </section>
  );
}
