/**
 * Getting a failure from the task pane to a human.
 *
 * "Contact support" used to be a `mailto:` ANCHOR, which desktop Word simply
 * refuses to follow: the user clicked it, nothing happened, and the request
 * id they needed only ever existed inside the draft that never opened.
 *
 * The destination is the project's public issue tracker, reached the two
 * ways that work from inside the webview: the diagnostics go on the clipboard, and the
 * pre-filled issue is opened through Office's sanctioned escape hatch. Either
 * step can be refused by the host, so each is attempted independently and the
 * user is told what actually happened; when both fail the block is put on
 * screen to copy by hand.
 */
import {
  SUPPORT_PUBLIC_NOTICE,
  SUPPORT_URL,
  supportDetailLines,
  type SupportIssueContext,
  type UserFacingError,
} from "@pandian/client";

export type SupportErrorFields = Pick<
  UserFacingError,
  "kind" | "status" | "code" | "requestId"
>;

export type SupportContext = SupportIssueContext;

/** The draft opened; with the clipboard refused, this title is the notice. */
export const SUPPORT_DRAFT_TITLE = "Issue draft opened";

/** Under the draft's title when the block was copied as well. */
export const SUPPORT_CLIPBOARD_TOO_MESSAGE =
  "The support details are also on your clipboard.";

/**
 * The block the user pastes into the support form. Pure and fully
 * parameterised so the exact text can be asserted.
 */
export function buildSupportDiagnostics(
  error: SupportErrorFields,
  context: SupportContext = {},
): string {
  // The same lines the support issue carries, from the one shared builder.
  // They go on a public tracker: no message text, page or note.
  return [
    SUPPORT_PUBLIC_NOTICE,
    "",
    "Pandian support details",
    ...supportDetailLines(error, context),
  ].join("\n");
}

export interface SupportHandoffResult {
  tone: "success" | "info";
  /** The notice's short headline. */
  title: string;
  /** The sentence under it, when there is more to say. */
  message?: string;
  /**
   * Present only when neither the draft nor the clipboard worked: the block
   * goes on screen so the user can select and copy it by hand.
   */
  details?: string;
}

/**
 * What to tell the user after trying the clipboard and the mail draft.
 *
 * There is no dead end: even with both refused they are told the address and
 * shown exactly what to send. Nothing here is an error — the failure they
 * came from was already reported; this is the hand-off.
 */
export function supportHandoffResult(args: {
  copied: boolean;
  opened: boolean;
  /** The diagnostics, surfaced only on the both-refused path. */
  details: string;
}): SupportHandoffResult {
  if (args.opened) {
    return args.copied
      ? {
          tone: "success",
          title: SUPPORT_DRAFT_TITLE,
          message: SUPPORT_CLIPBOARD_TOO_MESSAGE,
        }
      : { tone: "success", title: SUPPORT_DRAFT_TITLE };
  }
  if (args.copied) {
    return {
      tone: "info",
      title: "Details copied",
      message: `Paste them into a new issue at ${SUPPORT_URL}.`,
    };
  }
  return {
    tone: "info",
    title: `Report at ${SUPPORT_URL}`,
    details: args.details,
  };
}

export { SUPPORT_URL };
