import { redirect } from "next/navigation";
import { Header } from "@/components/ui/Header";
import { Icon } from "@/components/ui/Icon";
import { CustomerRow } from "@/components/ui/Rows";
import { EmptyState } from "@/components/ui/States";
import { getDb } from "@/server/db/client";
import { listMyAccounts } from "@/server/domain/portal";
import { getLocale, getT, requireActor, pageTitle } from "@/server/page";
import { PendingConnect } from "@/features/network/ConnectFlow";
import Link from "next/link";

export const generateMetadata = pageTitle("titles.myAccount");

/** One shop → straight to it. Several shops → choose (each account stays separate; no aggregation). */
export default async function CustomerHome() {
  const actor = await requireActor();
  const [t, locale] = [await getT(), await getLocale()];
  const accounts = await listMyAccounts(await getDb(), actor);
  if (accounts.length === 1) redirect(`/c/a/${accounts[0]!.id}`);
  return (
    <>
      <Header
        title={t("cust.profile")}
        actions={
          <Link className="ib" href="/c/profile" aria-label={t("cust.profile")}>
            <Icon name="user" size={24} />
          </Link>
        }
      />
      {accounts.length === 0 ? (
        <>
          <PendingConnect />
          <EmptyState icon="store" title={t("cust.noAccount")} />
        </>
      ) : (
        <div className="scroll">
          <PendingConnect />
          <div className="list">
            {accounts.map((a) => (
              <CustomerRow key={a.id} href={`/c/a/${a.id}`} name={a.shopName} sub={t("cust.youOwe")} balanceMinor={a.balanceMinor} locale={locale} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
