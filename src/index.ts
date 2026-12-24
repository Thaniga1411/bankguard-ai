import { buildApp } from "./api/server.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const { app, orchestrator } = await buildApp(config);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ port: config.port, host: config.host });
app.log.info({ mode: orchestrator.mode, model: config.model }, "BankGuard AI ready");
if (config.apiKeys.length === 0) app.log.warn("BANKGUARD_API_KEYS is empty: /v1 endpoints are unauthenticated");
