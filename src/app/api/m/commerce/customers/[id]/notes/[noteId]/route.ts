import { route } from "@/server/api/handler";
import { idParam } from "@/server/api/params";
import { deleteNote } from "@/server/commerce/crm";

export const DELETE = route({ auth: "merchant" }, ({ db, merchant, params }) => deleteNote(db, merchant, idParam(params), idParam(params, "noteId")));
