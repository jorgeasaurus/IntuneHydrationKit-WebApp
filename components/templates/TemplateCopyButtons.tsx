"use client";

import { Copy, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { copyTextToClipboard } from "@/components/templates/clipboard";

/** Copies the URL of the current page. */
export function CopyLinkButton() {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() =>
        void copyTextToClipboard(
          `${window.location.origin}${window.location.pathname}`,
          "Link copied to clipboard.",
          "Could not copy the link. Copy the URL from the address bar."
        )
      }
    >
      <Link2 className="size-4" aria-hidden="true" />
      Copy link
    </Button>
  );
}

interface CopyElementTextButtonProps {
  /** The id of the element whose text the button copies. */
  targetId: string;
  label: string;
  successMessage: string;
}

/**
 * Copies the text of another element on the page. The text is not sent to the
 * client a second time, so large JSON payloads stay small in the page data.
 */
export function CopyElementTextButton({
  targetId,
  label,
  successMessage,
}: CopyElementTextButtonProps) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() =>
        void copyTextToClipboard(
          document.getElementById(targetId)?.textContent ?? "",
          successMessage,
          "Could not copy the text. Select the text and copy it manually."
        )
      }
    >
      <Copy className="size-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
