import { SkeletonList } from "@/components/ui/States";
import { getT } from "@/server/page";

/** Shown while the server renders the next screen on a slow connection (never a blank page). */
export default async function Loading() {
  const t = await getT();
  return (
    <div className="scroll" style={{ paddingTop: 16 }}>
      <SkeletonList rows={5} label={t("common.loading")} />
    </div>
  );
}
