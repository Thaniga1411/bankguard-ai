import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  BANKGUARD_MODEL: z.string().default("claude-opus-5-5"),
  BANKGUARD_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  BANKGUARD_MAX_AGENT_STEPS: z.coerce.number().int().min(1).max(25).default(8),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  BANKGUARD_API_KEYS: z.string().optional().default(""),
  AUDIT_LOG_PATH: z.string().optional().default(""),
});

export type AppConfig = {
  anthropicApiKey: string;
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  maxAgentSteps: number;
  port: number;
  host: string;
  logLevel: z.infer<typeof EnvSchema>["LOG_LEVEL"];
  apiKeys: string[];
  auditLogPath: string;
  llmEnabled: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.parse(env);
  return {
    anthropicApiKey: parsed.ANTHROPIC_API_KEY,
    model: parsed.BANKGUARD_MODEL,
    effort: parsed.BANKGUARD_EFFORT,
    maxAgentSteps: parsed.BANKGUARD_MAX_AGENT_STEPS,
    port: parsed.PORT,
    host: parsed.HOST,
    logLevel: parsed.LOG_LEVEL,
    apiKeys: parsed.BANKGUARD_API_KEYS.split(",").map((k) => k.trim()).filter(Boolean),
    auditLogPath: parsed.AUDIT_LOG_PATH,
    llmEnabled: parsed.ANTHROPIC_API_KEY.length > 0,
  };
}
