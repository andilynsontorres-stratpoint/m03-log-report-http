/**
 * Environment configuration, validated once at startup.
 *
 * There is no dotenv dependency: Node itself reads env files with
 * `node --env-file=.env`. Values still arrive as strings and still need
 * checking before the rest of the program trusts them.
 */
const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40 });

const DEFAULTS = Object.freeze({ PORT: 3000, LOG_LEVEL: "info" });

export function loadConfig(env = process.env) {
  const errors = [];

  const port = Number(env.PORT ?? DEFAULTS.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    errors.push(`PORT must be an integer between 0 and 65535, got "${env.PORT}"`);
  }

  const logLevel = String(env.LOG_LEVEL ?? DEFAULTS.LOG_LEVEL).toLowerCase();
  if (!Object.hasOwn(LEVELS, logLevel)) {
    errors.push(
      `LOG_LEVEL must be one of ${Object.keys(LEVELS).join(", ")}, got "${env.LOG_LEVEL}"`,
    );
  }

  if (errors.length > 0) {
    throw new Error(`Invalid configuration:\n- ${errors.join("\n- ")}`);
  }

  return Object.freeze({ port, logLevel });
}

export function createLogger(level) {
  const threshold = LEVELS[level];
  return (messageLevel, message) => {
    if (LEVELS[messageLevel] >= threshold) {
      // Diagnostics go to stderr so a caller can pipe program output cleanly.
      console.error(`[${messageLevel}] ${message}`);
    }
  };
}
