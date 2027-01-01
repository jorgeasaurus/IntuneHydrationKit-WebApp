"use client";

import { memo, useMemo } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowRight, Copy, FileCode2, Loader2 } from "lucide-react";
import { AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { DescriptionHelp } from "@/components/templates/DescriptionHelp";
import { HighlightedJson } from "@/components/templates/HighlightedJson";
import { getTemplatePath, type TemplateDocumentationItem } from "@/lib/templates/catalog";
import {
  buildPayloadHighlights,
  getWin32Scripts,
  showSubcategoryBadge,
} from "@/lib/templates/presentation";

const PowerShellScriptPanel = dynamic(() =>
  import("@/components/templates/PowerShellScriptPanel").then(
    (module) => module.PowerShellScriptPanel
  )
);

export interface CatalogPayloadState {
  status: "loading" | "ready" | "error";
  data?: unknown;
  error?: string;
}

interface CatalogItemRowProps {
  item: TemplateDocumentationItem;
  payloadState?: CatalogPayloadState;
  onCopyPayload: (itemId: string) => void;
}

function PayloadHighlightsGrid({
  itemId,
  highlights,
}: {
  itemId: string;
  highlights: ReturnType<typeof buildPayloadHighlights>;
}) {
  if (highlights.length === 0) return null;

  return (
    <div className="space-y-3">
      <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
        Human-readable summary
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {highlights.map((highlight) => (
          <div
            key={`${itemId}-${highlight.label}`}
            className="rounded-2xl border border-border/60 bg-black/20 p-4"
          >
            <div className="text-xs font-mono uppercase tracking-[0.2em] text-muted-foreground">
              {highlight.label}
            </div>
            <div className="mt-2 break-words text-sm font-medium text-foreground">
              {highlight.value}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MetadataSummaryGrid({ item }: { item: TemplateDocumentationItem }) {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      <div className="rounded-2xl border border-border/60 bg-black/20 p-4">
        <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
          Category
        </div>
        <div className="mt-2 text-sm font-semibold text-foreground">{item.categoryLabel}</div>
      </div>
      <div className="rounded-2xl border border-border/60 bg-black/20 p-4">
        <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
          Type
        </div>
        <div className="mt-2 text-sm font-semibold text-foreground">{item.itemType}</div>
      </div>
      <div className="rounded-2xl border border-border/60 bg-black/20 p-4">
        <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
          Platform
        </div>
        <div className="mt-2 text-sm font-semibold text-foreground">
          {item.platform ?? "General"}
        </div>
      </div>
      <div className="rounded-2xl border border-border/60 bg-black/20 p-4">
        <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
          Source
        </div>
        <div className="mt-2 text-sm font-semibold text-foreground">
          {item.sourcePath ? "Manifest-backed" : "Bundled payload"}
        </div>
      </div>
    </div>
  );
}

export const CatalogItemRow = memo(function CatalogItemRow({
  item,
  payloadState,
  onCopyPayload,
}: CatalogItemRowProps) {
  const payloadData = payloadState?.status === "ready" ? payloadState.data : undefined;
  const highlights = useMemo(() => buildPayloadHighlights(payloadData), [payloadData]);
  const win32Scripts = useMemo(() => getWin32Scripts(payloadData), [payloadData]);

  return (
    <AccordionItem value={item.id} className="border-b border-border/60 px-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 flex-1">
          <AccordionTrigger className="hover:no-underline">
            <div className="flex w-full flex-col gap-3 pr-6 text-left">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-semibold text-foreground">{item.displayName}</span>
                <span className="rounded-full border border-border/70 bg-black/20 px-2.5 py-1 text-[11px] font-mono uppercase tracking-[0.18em] text-muted-foreground">
                  {item.itemType}
                </span>
                {item.platform ? (
                  <span className="rounded-full border border-border/70 bg-background/70 px-2.5 py-1 text-[11px] font-mono uppercase tracking-[0.18em] text-muted-foreground">
                    {item.platform}
                  </span>
                ) : null}
                {showSubcategoryBadge(item) ? (
                  <span className="rounded-full border border-border/70 bg-background/70 px-2.5 py-1 text-[11px] font-mono uppercase tracking-[0.18em] text-muted-foreground">
                    {item.subcategory}
                  </span>
                ) : null}
              </div>
              <p className="max-w-4xl text-sm leading-6 text-muted-foreground">
                {item.description}
              </p>
              {item.sourcePath ? (
                <div className="font-mono text-xs text-muted-foreground">{item.sourcePath}</div>
              ) : null}
            </div>
          </AccordionTrigger>
          {item.helpUrl ? (
            <div className="pb-3">
              <DescriptionHelp
                href={item.helpUrl}
                label="Assignment guidance"
                ariaLabel={`Assignment guidance for ${item.displayName}`}
              />
            </div>
          ) : null}
        </div>
        <Link
          href={getTemplatePath(item)}
          // Detail pages embed the full payload. Do not download them for every visible row.
          prefetch={false}
          aria-label={`Details for ${item.displayName}`}
          className="mb-4 inline-flex shrink-0 items-center gap-1.5 self-start rounded-md border border-border/70 bg-background/70 px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:border-foreground/40 hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none sm:mb-0 sm:self-center"
        >
          Details
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
      <AccordionContent className="space-y-5 pb-6">
        <MetadataSummaryGrid item={item} />

        {payloadState?.status === "loading" ? (
          <div className="flex items-center gap-3 rounded-2xl border border-border/60 bg-black/20 p-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
            Loading raw JSON for this template…
          </div>
        ) : null}

        {payloadState?.status === "error" ? (
          <div className="rounded-2xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-muted-foreground">
            {payloadState.error}
          </div>
        ) : null}

        {payloadState?.status === "ready" ? (
          <>
            <PayloadHighlightsGrid itemId={item.id} highlights={highlights} />

            {win32Scripts.length > 0 ? (
              <div className="space-y-4">
                {win32Scripts.map((script) => (
                  <PowerShellScriptPanel
                    key={script.key}
                    id={`${item.id}-${script.key}`}
                    title={script.title}
                    content={script.content}
                  />
                ))}
              </div>
            ) : null}

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
                  Raw JSON
                </div>
                <Button variant="outline" size="sm" onClick={() => onCopyPayload(item.id)}>
                  <Copy className="size-4" />
                  Copy
                </Button>
              </div>
              <div className="overflow-hidden rounded-2xl border border-border/70 bg-[#050816]">
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-2 text-xs font-mono uppercase tracking-[0.24em] text-slate-400">
                  <span className="flex items-center gap-2">
                    <FileCode2 className="size-3.5" />
                    Import-ready payload
                  </span>
                  <span>{item.itemType}</span>
                </div>
                <pre className="max-h-[480px] overflow-auto p-4 text-xs leading-6 text-white selection:bg-white/20">
                  <code className="font-mono">
                    <HighlightedJson payload={payloadState.data} />
                  </code>
                </pre>
              </div>
            </div>
          </>
        ) : null}
      </AccordionContent>
    </AccordionItem>
  );
});
