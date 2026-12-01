// Where personal-agents runs (design §14): AGENTS_URL (on the server
// http://personal-agents:8080) and the service token Flowplan sends it.
// Without AGENTS_URL the agents module stays off (lib/instance-settings.ts).
export const agentsUrl = () => (process.env.AGENTS_URL || "").trim().replace(/\/+$/, "");
export const agentsConfigured = () => !!agentsUrl();
export const agentsServiceToken = () => (process.env.AGENTS_SERVICE_TOKEN || "").trim();
