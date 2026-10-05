import { LinkButton } from "./Button";
import { Icon } from "./Icon";

/** Permission denied state (S03): explains, never just hides content silently. */
export function Forbidden({ title, body, backHref, backLabel }: { title: string; body: string; backHref: string; backLabel: string }) {
  return (
    <div className="center-col">
      <span className="ic-c ic-xl bg-neutral">
        <Icon name="lock" size={34} />
      </span>
      <h1 className="h2">{title}</h1>
      <p className="p" style={{ maxWidth: 300 }}>
        {body}
      </p>
      <div style={{ width: "100%", maxWidth: 320 }}>
        <LinkButton href={backHref} variant="ghost">
          {backLabel}
        </LinkButton>
      </div>
    </div>
  );
}
