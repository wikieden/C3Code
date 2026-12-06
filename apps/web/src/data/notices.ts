/**
 * Pre-start notices as fixed ids (M7 plan 3.4). The server will declare them with each
 * provider; the interface turns ids into words and never looks at a provider's name.
 * M5 does not send them yet, so with the real server only the notices that follow from
 * declared capabilities are shown until M7 step 7.
 */
import type { ProviderInfo } from "@c3code/contracts"

export const NOTICE_IDS = [
  "cooperative-gate",
  "network-not-sandboxed",
  "every-action-asks",
  "content-to-deepseek",
  "own-subagents-not-managed",
] as const
export type NoticeId = (typeof NOTICE_IDS)[number]

export const UNAVAILABLE_REASONS = ["not-configured", "safeguard-missing", "wrong-version"] as const
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number]

/** `ProviderInfo` plus the two fields M7 step 7 adds. Both are optional until then. */
export type ProviderEntry = ProviderInfo & {
  readonly notices?: ReadonlyArray<NoticeId> | undefined
  readonly unavailableReason?: UnavailableReason | undefined
}
