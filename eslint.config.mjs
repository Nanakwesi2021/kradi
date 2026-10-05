import next from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const config = [
  ...next,
  ...nextTs,
  { ignores: [".next/**", "node_modules/**", "docs/**", "drizzle/**", "next-env.d.ts"] },
  { rules: { "no-console": ["error", { allow: ["warn", "error"] }] } },
];
export default config;
