import { ConnectivityChecks } from "./insights/ConnectivityChecks";
import { QuotaCard } from "./insights/QuotaCard";
import { RulesCard } from "./insights/RulesCard";
import { type InsightSample, RuntimeHistoryCard } from "./insights/RuntimeHistoryCard";
import { InsightsLayout } from "./NetworkShapes";
import "./network-insights.css";

export default function NetworkInsights(props: InsightSample) {
  return (
    <InsightsLayout
      history={<RuntimeHistoryCard {...props} />}
      checks={<ConnectivityChecks />}
      rules={<RulesCard />}
      quotas={<QuotaCard />}
    />
  );
}
