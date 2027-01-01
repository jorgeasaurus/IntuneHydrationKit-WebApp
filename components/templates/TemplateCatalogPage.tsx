"use client";

import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import Link from "next/link";
import { ArrowRight, Boxes, Loader2, Sparkles } from "lucide-react";
import { Navigation } from "@/components/Navigation";
import { Accordion } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CatalogCategoryGrid } from "@/components/templates/CatalogCategoryGrid";
import { CatalogFilterSidebar } from "@/components/templates/CatalogFilterSidebar";
import { CatalogItemRow, type CatalogPayloadState } from "@/components/templates/CatalogItemRow";
import { DescriptionHelp } from "@/components/templates/DescriptionHelp";
import { copyTextToClipboard } from "@/components/templates/clipboard";
import {
  getPlatformFilterOrder,
  loadTemplateDocumentationCatalog,
  loadTemplateDocumentationPayload,
  TEMPLATE_DOCUMENTATION_CATEGORY_ORDER,
  type TemplateDocumentationCatalog,
  type TemplateDocumentationCategorySummary,
  type TemplateDocumentationItem,
} from "@/lib/templates/catalog";
import { matchesTemplateSearch } from "@/lib/templates/presentation";
import type { TaskCategory } from "@/types/hydration";

const INITIAL_VISIBLE_ITEMS = 60;
const VISIBLE_ITEMS_INCREMENT = 120;

interface CatalogFilterState {
  searchQuery: string;
  activeCategory: "all" | TaskCategory;
  activePlatform: "all" | string;
  openCategories: Set<TaskCategory>;
  visibleItems: Record<string, number>;
}

type CatalogFilterAction =
  | { type: "setSearch"; query: string }
  | { type: "selectAllCategories" }
  | { type: "selectCategory"; category: TaskCategory }
  | { type: "setPlatform"; platform: "all" | string }
  | { type: "toggleCategory"; category: TaskCategory }
  | { type: "showMore"; category: TaskCategory }
  | { type: "initVisible" };

function createInitialFilterState(): CatalogFilterState {
  return {
    searchQuery: "",
    activeCategory: "all",
    activePlatform: "all",
    openCategories: new Set<TaskCategory>(["groups"]),
    visibleItems: {},
  };
}

function catalogFilterReducer(
  state: CatalogFilterState,
  action: CatalogFilterAction
): CatalogFilterState {
  switch (action.type) {
    case "setSearch":
      return { ...state, searchQuery: action.query };
    case "selectAllCategories":
      return { ...state, activeCategory: "all" };
    case "selectCategory": {
      const nextOpen = new Set(state.openCategories);
      nextOpen.add(action.category);
      return { ...state, activeCategory: action.category, openCategories: nextOpen };
    }
    case "setPlatform":
      return { ...state, activePlatform: action.platform };
    case "toggleCategory": {
      const nextOpen = new Set(state.openCategories);
      if (nextOpen.has(action.category)) nextOpen.delete(action.category);
      else nextOpen.add(action.category);
      return { ...state, openCategories: nextOpen };
    }
    case "showMore":
      return {
        ...state,
        visibleItems: {
          ...state.visibleItems,
          [action.category]:
            (state.visibleItems[action.category] ?? INITIAL_VISIBLE_ITEMS) + VISIBLE_ITEMS_INCREMENT,
        },
      };
    case "initVisible":
      return {
        ...state,
        visibleItems: Object.fromEntries(
          TEMPLATE_DOCUMENTATION_CATEGORY_ORDER.map((category) => [category, INITIAL_VISIBLE_ITEMS])
        ),
      };
  }
}

interface CatalogCategorySectionProps {
  category: TaskCategory;
  categorySummary?: TemplateDocumentationCategorySummary | undefined;
  items: TemplateDocumentationItem[];
  isOpen: boolean;
  visibleLimit: number;
  payloadStates: Record<string, CatalogPayloadState>;
  onToggleCategory: (category: TaskCategory) => void;
  onShowMore: (category: TaskCategory) => void;
  onEnsurePayload: (item: TemplateDocumentationItem) => void;
  onCopyPayload: (itemId: string) => void;
}

function CatalogCategorySection({
  category,
  categorySummary,
  items,
  isOpen,
  visibleLimit,
  payloadStates,
  onToggleCategory,
  onShowMore,
  onEnsurePayload,
  onCopyPayload,
}: CatalogCategorySectionProps) {
  const renderedItems = items.slice(0, visibleLimit);
  const hasMore = renderedItems.length < items.length;

  return (
    <Card className="overflow-hidden border-border/70 bg-background/70 shadow-xl shadow-black/10">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => onToggleCategory(category)}
        className="w-full border-b border-border/60 bg-black/10 px-6 py-5 text-left"
      >
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="space-y-2">
            <div className="text-xs font-mono uppercase tracking-[0.26em] text-muted-foreground">
              {categorySummary?.label}
            </div>
            <div className="text-2xl font-black text-foreground">
              {items.length.toLocaleString()} matching item{items.length === 1 ? "" : "s"}
            </div>
            <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
              {categorySummary?.description}
            </p>
          </div>
          <div className="rounded-full border border-border/70 bg-background/60 px-3 py-1 text-xs font-mono text-muted-foreground">
            {isOpen ? "Collapse" : "Expand"}
          </div>
        </div>
      </button>
      {categorySummary?.helpUrl ? (
        <div className="border-b border-border/60 bg-black/10 px-6 pb-4">
          <DescriptionHelp
            href={categorySummary.helpUrl}
            ariaLabel={`Learn more about ${categorySummary.label}`}
          />
        </div>
      ) : null}

      {isOpen ? (
        <CardContent className="p-0">
          <Accordion
            type="single"
            collapsible
            className="w-full"
            onValueChange={(value) => {
              const item = renderedItems.find((entry) => entry.id === value);
              if (item) onEnsurePayload(item);
            }}
          >
            {renderedItems.map((item) => (
              <CatalogItemRow
                key={item.id}
                item={item}
                payloadState={payloadStates[item.id]}
                onCopyPayload={onCopyPayload}
              />
            ))}
          </Accordion>

          {hasMore ? (
            <div className="border-t border-border/60 p-6">
              <Button variant="outline" onClick={() => onShowMore(category)}>
                Show {Math.min(VISIBLE_ITEMS_INCREMENT, items.length - renderedItems.length)} more
              </Button>
            </div>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

function CatalogHeroHeader({ totalCount }: { totalCount: number | null }) {
  return (
    <div className="relative border-b border-border/70 px-6 py-8 sm:px-10">
      <div className="absolute inset-0 bg-[linear-gradient(180deg,hsl(var(--foreground)/0.04),transparent)]" />
      <div className="relative flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-3xl space-y-5">
          <div className="inline-flex items-center gap-2 rounded-full border border-border/80 bg-background/70 px-3 py-1 text-xs font-mono uppercase tracking-[0.32em] text-muted-foreground">
            <Boxes className="size-3.5" />
            Template Atlas
          </div>
          <div className="space-y-3">
            <h1 className="text-4xl font-black tracking-tight text-foreground sm:text-5xl lg:text-6xl">
              Inspect every payload before you import it.
            </h1>
            <p className="max-w-2xl text-base leading-7 text-muted-foreground sm:text-lg">
              This catalog shows the actual transformed templates the web app imports, including the{" "}
              <span className="font-mono text-foreground">[IHD]</span> prefix and hydration marker.
              Browse by category, search by keyword, and open raw payloads and Win32 scripts only
              when you need the full details.
            </p>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:min-w-[360px]">
          <div className="rounded-2xl border border-border/70 bg-black/20 p-4">
            <div className="text-xs font-mono uppercase tracking-[0.28em] text-muted-foreground">
              Importable items
            </div>
            <div className="mt-3 text-4xl font-black text-foreground">
              {totalCount !== null ? totalCount.toLocaleString() : "--"}
            </div>
            <div className="mt-2 text-sm text-muted-foreground">
              Indexed from the same sources used by the wizard and execution engine.
            </div>
          </div>
          <div className="rounded-2xl border border-border/70 bg-black/20 p-4">
            <div className="text-xs font-mono uppercase tracking-[0.28em] text-muted-foreground">
              Raw JSON
            </div>
            <div className="mt-3 flex items-center gap-2 text-lg font-semibold text-foreground">
              <Sparkles className="size-4 text-muted-foreground" />
              On-demand loading
            </div>
            <div className="mt-2 text-sm text-muted-foreground">
              Large baseline payloads and Win32 scripts are fetched only after expansion.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function TemplateCatalogPage() {
  const [catalog, setCatalog] = useState<TemplateDocumentationCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, dispatchFilters] = useReducer(catalogFilterReducer, undefined, createInitialFilterState);
  const [payloadStates, setPayloadStates] = useState<Record<string, CatalogPayloadState>>({});

  useEffect(() => {
    let isMounted = true;

    const loadCatalog = async () => {
      try {
        const result = await loadTemplateDocumentationCatalog();
        if (!isMounted) return;
        setCatalog(result);
        dispatchFilters({ type: "initVisible" });
      } catch (loadError) {
        if (!isMounted) return;
        setError(
          loadError instanceof Error ? loadError.message : "Failed to load the template catalog."
        );
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    void loadCatalog();
    return () => {
      isMounted = false;
    };
  }, []);

  const platforms = useMemo(
    () => (catalog ? getPlatformFilterOrder(catalog.items.map((item) => item.platform)) : []),
    [catalog]
  );

  const filteredItems = useMemo(() => {
    if (!catalog) return [];
    return catalog.items.filter((item) => {
      const categoryMatch = filters.activeCategory === "all" || item.category === filters.activeCategory;
      const platformMatch = filters.activePlatform === "all" || item.platform === filters.activePlatform;
      const searchMatch =
        filters.searchQuery.trim().length === 0 || matchesTemplateSearch(item, filters.searchQuery);
      return categoryMatch && platformMatch && searchMatch;
    });
  }, [catalog, filters.activeCategory, filters.activePlatform, filters.searchQuery]);

  const groupedItems = useMemo(() => {
    const groups = new Map<TaskCategory, TemplateDocumentationItem[]>();
    for (const item of filteredItems) {
      const list = groups.get(item.category) ?? [];
      list.push(item);
      groups.set(item.category, list);
    }

    return TEMPLATE_DOCUMENTATION_CATEGORY_ORDER.reduce<
      Array<{ category: TaskCategory; items: TemplateDocumentationItem[] }>
    >((ordered, category) => {
      const items = groups.get(category);
      if (items?.length) ordered.push({ category, items });
      return ordered;
    }, []);
  }, [filteredItems]);

  const activeCategorySummary = useMemo(() => {
    if (!catalog || filters.activeCategory === "all") return null;
    return catalog.categories.find((category) => category.id === filters.activeCategory) ?? null;
  }, [catalog, filters.activeCategory]);

  const ensurePayload = useCallback(
    async (item: TemplateDocumentationItem) => {
      const current = payloadStates[item.id];
      if (current?.status === "loading" || current?.status === "ready") return;

      setPayloadStates((previous) => ({ ...previous, [item.id]: { status: "loading" } }));
      try {
        const payload = await loadTemplateDocumentationPayload(item);
        setPayloadStates((previous) => ({ ...previous, [item.id]: { status: "ready", data: payload } }));
      } catch (payloadError) {
        setPayloadStates((previous) => ({
          ...previous,
          [item.id]: {
            status: "error",
            error:
              payloadError instanceof Error
                ? payloadError.message
                : "Failed to load template payload.",
          },
        }));
      }
    },
    [payloadStates]
  );

  const copyPayload = useCallback(
    (itemId: string) => {
      const payload = payloadStates[itemId]?.data;
      if (!payload) return;
      void copyTextToClipboard(
        JSON.stringify(payload, null, 2),
        "Template JSON copied to clipboard.",
        "Could not copy the template JSON. Select the JSON and copy it manually."
      );
    },
    [payloadStates]
  );

  const handleSelectCategory = useCallback((category: TaskCategory) => {
    dispatchFilters({ type: "selectCategory", category });
  }, []);

  const handleToggleCategory = useCallback((category: TaskCategory) => {
    dispatchFilters({ type: "toggleCategory", category });
  }, []);

  const handleShowMore = useCallback((category: TaskCategory) => {
    dispatchFilters({ type: "showMore", category });
  }, []);

  const handleEnsurePayload = useCallback(
    (item: TemplateDocumentationItem) => {
      void ensurePayload(item);
    },
    [ensurePayload]
  );

  return (
    <div className="min-h-screen relative">
      <div className="relative z-10">
        <Navigation />

        <main className="pt-24 pb-20">
          <section className="container mx-auto px-4 sm:px-6">
            <div className="mx-auto max-w-7xl space-y-10">
              <div className="overflow-hidden rounded-[32px] border border-border/70 bg-background/80 shadow-2xl shadow-black/20 backdrop-blur-xl">
                <CatalogHeroHeader totalCount={catalog ? catalog.totalCount : null} />

                <div className="grid gap-6 px-6 py-6 sm:px-10 lg:grid-cols-[320px,minmax(0,1fr)]">
                  <CatalogFilterSidebar
                    searchQuery={filters.searchQuery}
                    onSearchChange={(query) => dispatchFilters({ type: "setSearch", query })}
                    activeCategory={filters.activeCategory}
                    onSelectAllCategories={() => dispatchFilters({ type: "selectAllCategories" })}
                    onSelectCategory={handleSelectCategory}
                    categories={catalog?.categories ?? []}
                    activePlatform={filters.activePlatform}
                    onSelectPlatform={(platform) => dispatchFilters({ type: "setPlatform", platform })}
                    platforms={platforms}
                    visibleItemCount={filteredItems.length}
                    activeCategorySummary={activeCategorySummary}
                  />

                  <div className="space-y-6">
                    {loading ? (
                      <Card className="border-border/70 bg-background/70 shadow-xl shadow-black/10">
                        <CardContent className="flex min-h-[360px] items-center justify-center gap-3">
                          <Loader2 className="size-5 animate-spin text-muted-foreground" />
                          <span className="text-sm text-muted-foreground">
                            Indexing the template catalog…
                          </span>
                        </CardContent>
                      </Card>
                    ) : error ? (
                      <Card className="border-destructive/40 bg-background/70 shadow-xl shadow-black/10">
                        <CardContent className="space-y-4 p-6">
                          <h2 className="text-lg font-semibold text-foreground">
                            Could not load the template catalog
                          </h2>
                          <p className="text-sm leading-6 text-muted-foreground">{error}</p>
                        </CardContent>
                      </Card>
                    ) : (
                      <>
                        <CatalogCategoryGrid
                          categories={catalog?.categories ?? []}
                          activeCategory={filters.activeCategory}
                          onSelectCategory={handleSelectCategory}
                        />

                        <div className="flex flex-col gap-3 rounded-2xl border border-border/70 bg-background/70 px-5 py-4 shadow-xl shadow-black/10 md:flex-row md:items-center md:justify-between">
                          <div>
                            <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
                              Inspection mode
                            </div>
                            <div className="mt-2 text-sm leading-6 text-muted-foreground">
                              Summaries show the import-ready payload. Expand any row to inspect the
                              exact JSON and Win32 wrapper scripts the app will use.
                            </div>
                          </div>
                          <Button asChild variant="outline">
                            <Link href="/wizard">
                              Open the wizard
                              <ArrowRight className="size-4" />
                            </Link>
                          </Button>
                        </div>

                        <div className="space-y-4">
                          {groupedItems.length === 0 ? (
                            <Card className="border-border/70 bg-background/70 shadow-xl shadow-black/10">
                              <CardContent className="space-y-3 p-6">
                                <div className="text-lg font-semibold text-foreground">
                                  No matching templates
                                </div>
                                <p className="text-sm leading-6 text-muted-foreground">
                                  Try a broader search term or clear the active category and platform
                                  filters.
                                </p>
                              </CardContent>
                            </Card>
                          ) : (
                            groupedItems.map(({ category, items }) => (
                              <CatalogCategorySection
                                key={category}
                                category={category}
                                categorySummary={catalog?.categories.find(
                                  (entry) => entry.id === category
                                )}
                                items={items}
                                isOpen={filters.openCategories.has(category)}
                                visibleLimit={filters.visibleItems[category] ?? INITIAL_VISIBLE_ITEMS}
                                payloadStates={payloadStates}
                                onToggleCategory={handleToggleCategory}
                                onShowMore={handleShowMore}
                                onEnsurePayload={handleEnsurePayload}
                                onCopyPayload={copyPayload}
                              />
                            ))
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
