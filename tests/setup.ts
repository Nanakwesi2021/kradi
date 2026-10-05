import { beforeEach } from "vitest";
import { resetBreakers } from "@/server/resilience/breaker";

// Circuit breakers are process state (Phase 16): every test starts with closed circuits,
// so a failing provider in one test cannot fail-fast another.
beforeEach(() => resetBreakers());
