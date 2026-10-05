import { Icon, type IconName } from "./Icon";

export type BadgeTone = "credit" | "pay" | "warn" | "err" | "sync" | "neutral";

/** Status is always icon + word, never colour alone. */
export function Badge({ tone, icon, children }: { tone: BadgeTone; icon?: IconName; children: React.ReactNode }) {
  return (
    <span className={`badge bg-${tone}`}>
      {icon ? <Icon name={icon} size={14} stroke={2.4} /> : null}
      {children}
    </span>
  );
}
