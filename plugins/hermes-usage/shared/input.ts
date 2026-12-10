import { z } from "zod";

/**
 * Locators handed back to the daemon on every refresh. Paths and opaque account ids only:
 * a credential never crosses this boundary, so a leaked `input` can expose nothing usable.
 */
export const googleAccountInputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("oauth"),
      storePath: z.string().min(1),
      sub: z.string().min(1),
      dbPath: z.string().min(1),
      hermesHome: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("api_key"),
      envPath: z.string().min(1),
      dbPath: z.string().min(1),
      hermesHome: z.string().min(1),
    })
    .strict(),
]);

export type GoogleAccountInput = z.infer<typeof googleAccountInputSchema>;
export type GoogleOauthInput = Extract<GoogleAccountInput, { kind: "oauth" }>;
export type GoogleApiKeyInput = Extract<GoogleAccountInput, { kind: "api_key" }>;

export const cliUsageInputSchema = z.object({ hermesHome: z.string().min(1) }).strict();

export type HermesCliInput = z.infer<typeof cliUsageInputSchema>;
