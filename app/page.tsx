import Dashboard from "@/components/Dashboard";
import { buildMock } from "@/lib/mock";
import { buildDashboard } from "@/lib/dashboard";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ scenario?: string }> }) {
  const { scenario } = await searchParams;

  const { raw, scenario: sc } = buildMock(scenario);
  const placeholder = buildDashboard(raw, { source: "mock", updatedAt: Date.now(), scenario: sc });
  return <Dashboard initial={placeholder} />;
}
