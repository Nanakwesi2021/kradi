import { LinkButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/States";
import { getT } from "@/server/page";

export default async function NotFound() {
  const t = await getT();
  return (
    <main id="main" className="app">
      <EmptyState
        icon="search"
        title={t("states.notFoundTitle")}
        body={t("states.notFoundBody")}
        action={<LinkButton href="/">{t("states.home")}</LinkButton>}
      />
    </main>
  );
}
