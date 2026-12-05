// The Pi target for a Pandian model id, from the provider that serves it.
import { notOfferedOnDesktopMessage } from "../../desktop";
import { ProviderConfigurationError } from "../providerErrors";
import { usableProviderFor } from "../providerConfig";
import type { Provider, UserApiKeys } from "../types";
import type { LoadedPi } from "./load";
import { OWN_TARGETS, type PiTarget, type TargetBuilder } from "./models";
import { PROVIDER_TARGETS } from "./providerTargets";

const TARGETS: Record<Provider, TargetBuilder> = {
  ...OWN_TARGETS,
  ...PROVIDER_TARGETS,
  // Served by the CLI layer before Pi is reached.
  cli: () => {
    throw new ProviderConfigurationError("A CLI model does not run on Pi.");
  },
  vercel: () => {
    throw new ProviderConfigurationError(notOfferedOnDesktopMessage("Vercel AI Gateway"));
  },
};

export function resolvePiTarget(
  pi: LoadedPi,
  model: string,
  apiKeys?: UserApiKeys,
): PiTarget {
  return TARGETS[usableProviderFor(model, apiKeys)]({ pi, model, apiKeys });
}
