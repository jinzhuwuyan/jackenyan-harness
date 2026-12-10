import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  ExternalLink,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  DEFAULT_MONID_BASE_URL,
  MONID_API_KEYS_URL,
  monidSettings,
  type MonidSettingsValues,
  type MonidStatus,
  monidStatusRpc,
} from "../shared/contracts";

type StatusState = MonidStatus | null;
type ValidationErrorText = string | null;

function formatKeySource(status: StatusState): string {
  if (!status) return "Checking...";
  if (status.keySource === "settings") {
    return status.maskedKey ? `Settings override (${status.maskedKey})` : "Settings override";
  }
  if (status.keySource === "env") {
    return status.maskedKey ? `MONID_API_KEY env (${status.maskedKey})` : "MONID_API_KEY env";
  }
  return "Not configured";
}

export function MonidSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(monidSettings);
  const fetchStatus = useRpc(monidStatusRpc);
  const toast = useToast();

  const [status, setStatus] = useState<StatusState>(null);
  const [checking, setChecking] = useState(false);
  const [draftKey, setDraftKey] = useState("");
  const [draftBaseUrl, setDraftBaseUrl] = useState("");
  const [draftTimeout, setDraftTimeout] = useState("");
  const [advancedInitialized, setAdvancedInitialized] = useState(false);
  const [timeoutError, setTimeoutError] = useState<ValidationErrorText>(null);

  const keyInputRef = useRef<SettingsInputHandle | null>(null);
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const fetchStatusRef = useRef(fetchStatus);
  fetchStatusRef.current = fetchStatus;
  const mountedRef = useRef(true);
  const statusReqSeqRef = useRef(0);
  const lastToastedSaveErrorRef = useRef<string | null>(null);

  const runStatusCheck = useCallback(async (notifyUser: boolean) => {
    const seq = ++statusReqSeqRef.current;
    setChecking(true);
    try {
      const result = await fetchStatusRef.current({});
      if (!mountedRef.current || seq !== statusReqSeqRef.current) return;
      setStatus(result);
      if (notifyUser) {
        if (result.ok) {
          const detail = [result.identity, result.balanceText].filter(Boolean).join(" · ");
          toastRef.current.show(detail ? `Connected: ${detail}` : "Monid API connection verified.", {
            variant: "success",
          });
        } else {
          toastRef.current.error(result.error ?? "Monid connection check failed.");
        }
      }
    } catch (err: unknown) {
      if (!mountedRef.current || seq !== statusReqSeqRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setStatus((prev) => ({
        hasKey: prev?.hasKey ?? false,
        keySource: prev?.keySource ?? "none",
        maskedKey: prev?.maskedKey ?? "",
        baseUrl: prev?.baseUrl ?? DEFAULT_MONID_BASE_URL,
        freeOnly: prev?.freeOnly ?? true,
        ok: false,
        error: msg,
      }));
      if (notifyUser) {
        toastRef.current.error(msg);
      }
    } finally {
      if (mountedRef.current && seq === statusReqSeqRef.current) {
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void runStatusCheck(false);
    return () => {
      mountedRef.current = false;
    };
  }, [runStatusCheck]);

  const currentSaveError = settings.status === "ready" ? settings.saveError : null;
  useEffect(() => {
    if (currentSaveError && currentSaveError !== lastToastedSaveErrorRef.current) {
      lastToastedSaveErrorRef.current = currentSaveError;
      toastRef.current.error(currentSaveError);
    } else if (!currentSaveError) {
      lastToastedSaveErrorRef.current = null;
    }
  }, [currentSaveError]);

  useEffect(() => {
    if (settings.status === "ready" && !advancedInitialized) {
      setDraftBaseUrl(settings.values.baseUrl);
      setDraftTimeout(String(settings.values.pollTimeoutSec));
      setAdvancedInitialized(true);
    }
  }, [settings, advancedInitialized]);

  const styles = useMemo(
    () => ({
      root: {
        flex: 1,
        backgroundColor: theme.colors.surface0,
      },
      container: {
        padding: layout.compact ? 16 : 24,
        gap: 20,
      },
      valueText: {
        color: theme.colors.foreground,
        fontSize: 13,
      },
      mutedText: {
        color: theme.colors.foregroundMuted,
        fontSize: 13,
      },
      okText: {
        color: theme.colors.statusSuccess,
        fontSize: 13,
      },
      warnText: {
        color: theme.colors.statusWarning,
        fontSize: 13,
      },
      dangerText: {
        color: theme.colors.statusDanger,
        fontSize: 13,
      },
      linkText: {
        color: theme.colors.accent,
        fontSize: 13,
      },
      statusBlock: {
        alignItems: layout.compact ? ("flex-start" as const) : ("flex-end" as const),
        gap: 2,
      },
    }),
    [theme, layout.compact],
  );

  if (settings.status === "loading") {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.container}>
        <Text style={styles.mutedText}>Loading Monid API settings...</Text>
      </ScrollView>
    );
  }

  if (settings.status === "error") {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.container}>
        <SettingsSection title="Monid API">
          <SettingsCard>
            <SettingsAction
              label="Failed to load settings"
              hint={settings.error}
              actionLabel="Retry"
              onPress={() => {
                void settings.reload();
              }}
            />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  if (settings.status === "invalid") {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.container}>
        <SettingsSection title="Monid API">
          <SettingsCard>
            <SettingsAction
              label="Stored settings are invalid"
              hint={settings.error}
              actionLabel="Reset to defaults"
              disabled={settings.saving}
              onPress={() => {
                void settings.reset().then((ok) => {
                  if (ok) {
                    toast.show("Monid settings reset to defaults.", { variant: "info" });
                    void runStatusCheck(false);
                  }
                });
              }}
            />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  const { values, revision } = settings;

  const savePatch = async (patch: Partial<MonidSettingsValues>, successToast?: string) => {
    const next: MonidSettingsValues = {
      ...values,
      ...patch,
    };
    const saved = await settings.save(next, revision);
    if (saved && successToast) {
      toastRef.current.show(successToast, { variant: "success" });
    }
    return saved;
  };

  const hasSavedOverride = values.apiKeyOverride.trim().length > 0;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.container}>
      <SettingsSection title="Connection & wallet status">
        <SettingsCard>
          <SettingsRow
            label="Key source"
            hint={
              status
                ? `Endpoint: ${status.baseUrl} · Mode: ${status.freeOnly ? "Free Social Only ($0.00 guard)" : "All Monid endpoints"}`
                : "Checking configured credentials..."
            }
          >
            <Text selectable style={status?.hasKey ? styles.valueText : styles.warnText}>
              {formatKeySource(status)}
            </Text>
          </SettingsRow>

          <SettingsRow
            label="Identity & authentication"
            hint={status?.error ? status.error : "Verified via GET /v1/auth/whoami"}
          >
            <View style={styles.statusBlock}>
              <Text
                selectable
                style={checking ? styles.mutedText : status?.ok ? styles.okText : styles.dangerText}
              >
                {checking
                  ? "Checking..."
                  : status?.ok
                    ? (status.identity ?? "Connected")
                    : status?.hasKey
                      ? "Authentication failed"
                      : "No API key"}
              </Text>
            </View>
          </SettingsRow>

          <SettingsRow
            label="Wallet balance"
            hint="Free Social API ($0.00): 50 calls/hour, 200/day across Reddit, TikTok & YouTube (300/day across all free tools, resets 00:00 UTC)."
          >
            <Text selectable style={status?.balanceText ? styles.valueText : styles.mutedText}>
              {status?.balanceText ?? "—"}
            </Text>
          </SettingsRow>

          <SettingsAction
            label="Verify credentials & live balance"
            hint="Runs whoami and wallet/balance on the Paseo daemon without exposing your secret key."
            actionLabel={checking ? "Testing..." : "Test connection & balance"}
            disabled={checking || settings.saving}
            onPress={() => {
              void runStatusCheck(true);
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Cross-provider tool bridge">
        <SettingsCard>
          <SettingsSwitch
            label="Enable Monid tools"
            hint="Injects monid_social, monid_discover, monid_inspect, monid_run, and monid_wallet into every Paseo provider when an agent opens."
            value={values.enabled}
            disabled={settings.saving}
            onValueChange={(enabled) => {
              void savePatch({ enabled });
            }}
          />

          <SettingsSwitch
            label="Free Social Only ($0.00 guard)"
            hint="Allows all 17 $0.00 /free/* social endpoints (Reddit, TikTok, YouTube) and verified $0.00 tools while refusing any paid endpoint before execution."
            value={values.freeOnly}
            disabled={settings.saving}
            onValueChange={(freeOnly) => {
              void savePatch({ freeOnly }).then((saved) => {
                if (saved) void runStatusCheck(false);
              });
            }}
          />

          <SettingsSwitch
            label="Enable for background workers"
            hint="Makes Monid tools available to isolated parallel workers and background subagents in addition to interactive chats."
            value={values.backgroundAgents}
            disabled={settings.saving}
            onValueChange={(backgroundAgents) => {
              void savePatch({ backgroundAgents });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="API key configuration">
        <SettingsCard>
          <SettingsInput
            ref={keyInputRef}
            label="API key override (optional)"
            hint="Recommended: set the Windows user environment variable MONID_API_KEY so CLI scripts and Paseo share one key. Only set an override here if you want Paseo to use a separate key."
            placeholder={
              hasSavedOverride
                ? "Override saved — paste a new monid_... key to replace"
                : "Leave empty to use MONID_API_KEY environment variable"
            }
            secureTextEntry={true}
            disabled={settings.saving}
            error={settings.saveError}
            onChangeText={setDraftKey}
          />

          <SettingsAction
            label="Save key override"
            hint={
              hasSavedOverride
                ? "An override is currently active on this host."
                : "Currently inheriting MONID_API_KEY from the daemon host environment."
            }
            actionLabel="Save API key override"
            disabled={settings.saving || draftKey.trim().length === 0}
            onPress={() => {
              const trimmed = draftKey.trim();
              if (!trimmed) return;
              void savePatch({ apiKeyOverride: trimmed }, "Saved Monid API key override.").then((saved) => {
                if (saved) {
                  setDraftKey("");
                  keyInputRef.current?.replaceText("");
                  void runStatusCheck(false);
                }
              });
            }}
          />

          <SettingsAction
            label="Clear key override"
            hint="Removes the stored override and reverts back to MONID_API_KEY from the environment."
            actionLabel="Clear override"
            disabled={settings.saving || (!hasSavedOverride && draftKey.trim().length === 0)}
            onPress={() => {
              setDraftKey("");
              keyInputRef.current?.replaceText("");
              if (!hasSavedOverride) return;
              void savePatch({ apiKeyOverride: "" }, "Cleared override; using MONID_API_KEY env.").then(
                (saved) => {
                  if (saved) void runStatusCheck(false);
                },
              );
            }}
          />

          <SettingsRow
            label="Monid API keys dashboard"
            hint="Create a free key (no subscription required) or manage workspace scopes."
          >
            <ExternalLink href={MONID_API_KEYS_URL} accessibilityLabel="Open Monid API keys page">
              <Text style={styles.linkText}>app.monid.ai/access/api-keys</Text>
            </ExternalLink>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Advanced endpoint settings">
        <SettingsCard>
          <SettingsInput
            label="Monid API base URL"
            hint="Default: https://api.monid.ai"
            initialValue={values.baseUrl}
            placeholder={DEFAULT_MONID_BASE_URL}
            disabled={settings.saving}
            onChangeText={setDraftBaseUrl}
          />

          <SettingsInput
            label="Async run poll timeout (seconds)"
            hint="Maximum wait time (5 to 180 seconds) when polling HTTP 202 asynchronous runs."
            initialValue={String(values.pollTimeoutSec)}
            placeholder="60"
            disabled={settings.saving}
            error={timeoutError}
            onChangeText={(text) => {
              setDraftTimeout(text);
              setTimeoutError(null);
            }}
          />

          <SettingsAction
            label="Apply advanced settings"
            hint="Saves the API base URL and async polling timeout."
            actionLabel="Save advanced settings"
            disabled={settings.saving}
            onPress={() => {
              const parsedTimeout = Number.parseInt(draftTimeout.trim() || "60", 10);
              if (!Number.isFinite(parsedTimeout) || parsedTimeout < 5 || parsedTimeout > 180) {
                setTimeoutError("Poll timeout must be an integer between 5 and 180 seconds.");
                return;
              }
              setTimeoutError(null);
              const nextBaseUrl = draftBaseUrl.trim() || DEFAULT_MONID_BASE_URL;
              void savePatch(
                { baseUrl: nextBaseUrl, pollTimeoutSec: parsedTimeout },
                "Saved Monid advanced settings.",
              ).then((saved) => {
                if (saved) void runStatusCheck(false);
              });
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
