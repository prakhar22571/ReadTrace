import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import type { Env, Variables } from "./types";
import { REQUIRED_SECRETS, findEnvProblems, type GatedPrefix } from "./lib/env";
import { emailsRoute } from "./routes/emails";
import { pixelRoute } from "./routes/pixel";
import { clickRoute } from "./routes/click";
import { dashboardRoute } from "./routes/dashboard";

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Refuse to serve an authenticated surface if a secret it needs is missing or
// too weak, rather than quietly behaving as though every password were wrong.
// The specifics go to the log, not the response - these are public URLs. See
// REQUIRED_SECRETS for why /p and /c are excluded.
for (const prefix of Object.keys(REQUIRED_SECRETS) as GatedPrefix[]) {
  app.use(prefix, async (c, next) => {
    const problems = findEnvProblems(c.env, prefix);
    if (problems.length > 0) {
      console.error("readtrace-server is misconfigured:", problems.join("; "));
      return c.json({ error: "server is not configured" }, 503);
    }
    await next();
  });
}

app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Frame-Options", "DENY");
});

// Nothing behind auth should be cached: the dashboard HTML and both JSON
// endpoints are per-session views of tracking data, and /p already sets its
// own no-store headers for the recipient's client.
const noStore: MiddlewareHandler<{ Bindings: Env; Variables: Variables }> = async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
};

app.use("/api/*", noStore);
app.use("/dashboard/*", noStore);

// The extension calls the API from a content script running on
// mail.google.com, so this needs to be reachable cross-origin. There's no
// cookie-based session (auth is the X-Api-Key header), so a wide CORS
// policy here doesn't expose anything beyond what the header already gates.
app.use(
  "/api/*",
  cors({
    origin: "*",
    allowHeaders: ["Content-Type", "X-Api-Key"],
    allowMethods: ["GET", "POST"],
  }),
);

app.get("/", (c) => c.text("readtrace-server ok"));

app.route("/api/emails", emailsRoute);
app.route("/p", pixelRoute);
app.route("/c", clickRoute);
app.route("/dashboard", dashboardRoute);

export default app;
