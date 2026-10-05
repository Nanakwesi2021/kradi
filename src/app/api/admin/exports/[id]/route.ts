import { route } from "@/server/api/handler";
import { AppError } from "@/server/errors";
const id = (v?: string) => {
  if (!v || !/^[0-9a-f-]{36}$/.test(v)) throw new AppError("NOT_FOUND");
  return v;
};
import { downloadExport } from "@/server/admin/exports";

/** CSV download: the requester only, while ready; audited. */
export const GET = route({ auth: "admin" }, async ({ db, actor, params }) => {
  const f = await downloadExport(db, actor, id(params.id));
  return new Response(f.content, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${f.filename}"`, "cache-control": "no-store" },
  });
});
