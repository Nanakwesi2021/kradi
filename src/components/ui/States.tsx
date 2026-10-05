import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

/** Empty state: icon, title, one sentence, one action. Never blank. */
export function EmptyState({ icon, title, body, action }: { icon: IconName; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="center-col">
      <span className="ic-c ic-xl bg-neutral">
        <Icon name={icon} size={34} />
      </span>
      <h2 className="h2">{title}</h2>
      {body ? (
        <p className="p" style={{ maxWidth: 320 }}>
          {body}
        </p>
      ) : null}
      {action ? <div style={{ width: "100%", maxWidth: 320 }}>{action}</div> : null}
    </div>
  );
}

/** Error state: what happened, whether anything changed, what to do. */
export function ErrorState({ title, body, action, code }: { title: string; body: string; action?: ReactNode; code?: string }) {
  return (
    <div className="center-col" role="alert">
      <span className="ic-c ic-xl bg-err">
        <Icon name="alert" size={34} />
      </span>
      <h2 className="h2">{title}</h2>
      <p className="p" style={{ maxWidth: 320 }}>
        {body}
      </p>
      {action ? <div style={{ width: "100%", maxWidth: 320 }}>{action}</div> : null}
      {code ? <p className="cap">{code}</p> : null}
    </div>
  );
}

/** Skeleton rows that match the final list layout. */
export function SkeletonList({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div className="list" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row static">
          <span className="skel" style={{ width: 40, height: 40, borderRadius: 10 }} />
          <div className="grow stack-sm" style={{ gap: 6 }}>
            <span className="skel" style={{ height: 14, width: "50%" }} />
            <span className="skel" style={{ height: 12, width: "30%" }} />
          </div>
          <span className="skel" style={{ height: 16, width: 64 }} />
        </div>
      ))}
    </div>
  );
}
