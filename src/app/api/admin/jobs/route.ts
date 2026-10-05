import { route } from "@/server/api/handler";
import { jobHealth } from "@/server/jobs/runner";

export const GET = route({ auth: "admin", permission: "health.view" }, async ({ db }) => ({ jobs: await jobHealth(db) }));
