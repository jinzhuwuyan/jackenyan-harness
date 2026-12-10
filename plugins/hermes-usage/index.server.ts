import type { PluginServerContext } from "@getpaseo/plugin/server";
import { cliUsageInputSchema, googleAccountInputSchema } from "./shared/input.ts";
import { discoverGoogleAiUltra, fetchGoogleAiUltra } from "./server/google-ai-ultra.ts";
import { discoverHermesCliUsage, fetchHermesCliUsage } from "./server/hermes-cli-usage.ts";

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "hermes-google-ai-ultra",
    label: "Google AI Ultra",
    providers: ["hermes"],
    input: googleAccountInputSchema,
    discover: discoverGoogleAiUltra,
    fetch: fetchGoogleAiUltra,
  });
  server.registerUsageSource({
    id: "hermes-cli-usage",
    label: "Hermes",
    providers: ["hermes"],
    input: cliUsageInputSchema,
    discover: discoverHermesCliUsage,
    fetch: fetchHermesCliUsage,
  });
  return () => {};
}
