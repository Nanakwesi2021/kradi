import { Header } from "@/components/ui/Header";
import { AcceptInvitation } from "@/features/org/OrgForms";
import { getDb } from "@/server/db/client";
import { previewInvitation } from "@/server/org/members";
import { getT, requireActor, pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";

export const generateMetadata = pageTitle("org.joinTitle");

/** Invitation link (Phase 13 §15). Sign-in first; only the invited phone number sees and accepts it. */
export default async function Join({ params }: { params: Promise<{ token: string }> }) {
  const actor = await requireActor();
  const t = await getT();
  const { token } = await params;
  const inv = /^[A-Za-z0-9_-]{20,100}$/.test(token) ? await previewInvitation(await getDb(), actor, token) : null;
  return (
    <div className="app">
      <Header title={t("org.joinTitle")} />
      <div className="scroll" style={{ gap: 14 }}>
        {inv ? (
          <>
            <p className="t1" style={{ margin: 0, whiteSpace: "normal" }}>
              {t("org.joinBody", { org: inv.shop ? `${inv.org} · ${inv.shop}` : inv.org, role: t(`org.role_${inv.role}` as TKey) })}
            </p>
            <AcceptInvitation token={token} />
          </>
        ) : (
          <p className="banner bg-err rounded" role="alert">
            {t("org.joinInvalid")}
          </p>
        )}
      </div>
    </div>
  );
}
