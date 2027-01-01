"use client";

import { Filter, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { DescriptionHelp } from "@/components/templates/DescriptionHelp";
import type { TemplateDocumentationCategorySummary } from "@/lib/templates/catalog";
import type { TaskCategory } from "@/types/hydration";

const ACTIVE_FILTER_BUTTON_CLASSNAME =
  "border-white/20 bg-black text-white hover:bg-neutral-900 hover:text-white focus-visible:ring-white/40";

interface CatalogFilterSidebarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  activeCategory: "all" | TaskCategory;
  onSelectAllCategories: () => void;
  onSelectCategory: (category: TaskCategory) => void;
  categories: TemplateDocumentationCategorySummary[];
  activePlatform: "all" | string;
  onSelectPlatform: (platform: "all" | string) => void;
  platforms: string[];
  visibleItemCount: number;
  activeCategorySummary: TemplateDocumentationCategorySummary | null;
}

export function CatalogFilterSidebar({
  searchQuery,
  onSearchChange,
  activeCategory,
  onSelectAllCategories,
  onSelectCategory,
  categories,
  activePlatform,
  onSelectPlatform,
  platforms,
  visibleItemCount,
  activeCategorySummary,
}: CatalogFilterSidebarProps) {
  return (
    <div className="space-y-6">
      <Card className="border-border/70 bg-background/70 shadow-xl shadow-black/10">
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Search className="size-4 text-muted-foreground" />
            Filter the catalog
          </CardTitle>
          <CardDescription>
            Find exact objects by name, platform, source path, or policy type.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <label
              htmlFor="template-catalog-search"
              className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground"
            >
              Search
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="template-catalog-search"
                value={searchQuery}
                onChange={(event) => onSearchChange(event.target.value)}
                placeholder="Windows 11, Autopilot, Edge..."
                className="pl-9"
                aria-label="Search template catalog"
              />
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
              Category
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                className={activeCategory === "all" ? ACTIVE_FILTER_BUTTON_CLASSNAME : undefined}
                aria-pressed={activeCategory === "all"}
                onClick={onSelectAllCategories}
              >
                All
              </Button>
              {categories.map((category) => (
                <Button
                  key={category.id}
                  variant="outline"
                  size="sm"
                  className={
                    activeCategory === category.id ? ACTIVE_FILTER_BUTTON_CLASSNAME : undefined
                  }
                  aria-pressed={activeCategory === category.id}
                  onClick={() => onSelectCategory(category.id)}
                >
                  {category.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
              Platform
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                className={activePlatform === "all" ? ACTIVE_FILTER_BUTTON_CLASSNAME : undefined}
                aria-pressed={activePlatform === "all"}
                onClick={() => onSelectPlatform("all")}
              >
                All
              </Button>
              {platforms.map((platform) => (
                <Button
                  key={platform}
                  variant="outline"
                  size="sm"
                  className={
                    activePlatform === platform ? ACTIVE_FILTER_BUTTON_CLASSNAME : undefined
                  }
                  aria-pressed={activePlatform === platform}
                  onClick={() => onSelectPlatform(platform)}
                >
                  {platform}
                </Button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/70 bg-background/70 shadow-xl shadow-black/10">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Filter className="size-4 text-muted-foreground" />
            Result snapshot
          </CardTitle>
          <CardDescription>Counts update live as you narrow the catalog.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-2xl border border-border/70 bg-black/20 p-4">
            <div className="text-xs font-mono uppercase tracking-[0.24em] text-muted-foreground">
              Visible items
            </div>
            <div className="mt-2 text-3xl font-black text-foreground">
              {visibleItemCount.toLocaleString()}
            </div>
          </div>

          {activeCategorySummary ? (
            <div className="rounded-2xl border border-border/70 bg-black/20 p-4 text-sm text-muted-foreground">
              <div className="font-semibold text-foreground">{activeCategorySummary.label}</div>
              <p className="mt-2 leading-6">{activeCategorySummary.description}</p>
              {activeCategorySummary.helpUrl ? (
                <p className="mt-2">
                  <DescriptionHelp
                    href={activeCategorySummary.helpUrl}
                    ariaLabel={`Learn more about ${activeCategorySummary.label}`}
                  />
                </p>
              ) : null}
            </div>
          ) : (
            <div className="rounded-2xl border border-border/70 bg-black/20 p-4 text-sm leading-6 text-muted-foreground">
              Switch categories or search for a specific template family. The page keeps the heavy
              JSON payload behind each item until you open it.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
