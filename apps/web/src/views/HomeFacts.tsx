import type { ReactNode } from "react";

export type Fact = readonly [label: string, value: ReactNode];

export function HomeFacts({ rows, profile }: { rows: readonly Fact[]; profile?: boolean }) {
  return (
    <dl className={profile ? "home-profile-facts" : "home-facts"}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
