import type { Env } from "../types";

/**
 * An unset Worker secret arrives as undefined, and every auth check in this
 * codebase compares against it. Those comparisons already fail closed, but
 * they fail silently and identically to a wrong password - which is a
 * miserable thing to debug on a fresh deployment. Checking up front turns a
 * misconfiguration into an explicit error in the logs.
 *
 * Each surface only checks the secrets it uses, so a weak dashboard password
 * can't stop the extension from registering emails that are already sent.
 *
 * /p and /c deliberately aren't listed: neither reads a secret, and /p in
 * particular promises to return the pixel under all circumstances - refusing
 * it because an unrelated dashboard password is missing would break every
 * already-sent email in a recipient's inbox. Those two routes fail on their
 * own terms if the DB binding is absent.
 */
export const REQUIRED_SECRETS = {
  "/api/*": [{ name: "API_KEY", minLength: 16 }],
  "/dashboard/*": [
    { name: "SESSION_SECRET", minLength: 16 },
    { name: "DASHBOARD_PASSWORD", minLength: 12 },
  ],
} as const;

export type GatedPrefix = keyof typeof REQUIRED_SECRETS;

export function findEnvProblems(env: Env, prefix: GatedPrefix): string[] {
  const problems: string[] = [];

  for (const { name, minLength } of REQUIRED_SECRETS[prefix]) {
    const value = env[name];
    if (typeof value !== "string" || value.length === 0) {
      problems.push(`${name} is not set (wrangler secret put ${name})`);
    } else if (value.length < minLength) {
      problems.push(`${name} is shorter than the ${minLength}-character minimum`);
    }
  }

  if (!env.DB) problems.push("DB binding is missing (check wrangler.toml)");

  return problems;
}
