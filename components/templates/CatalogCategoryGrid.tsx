"use client";

import type { TemplateDocumentationCategorySummary } from "@/lib/templates/catalog";
import type { TaskCategory } from "@/types/hydration";

interface CatalogCategoryGridProps {
  categories: TemplateDocumentationCategorySummary[];
  activeCategory: "all" | TaskCategory;
  onSelectCategory: (category: TaskCategory) => void;
}

export function CatalogCategoryGrid({
  categories,
  activeCategory,
  onSelectCategory,
}: CatalogCategoryGridProps) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {categories.map((category) => (
        <button
          key={category.id}
          type="button"
          aria-label={`Show ${category.label} templates`}
          aria-describedby={`template-category-${category.id}-description`}
          aria-pressed={activeCategory === category.id}
          onClick={() => onSelectCategory(category.id)}
          className={`group relative flex h-full flex-col items-start justify-start rounded-2xl border border-border/70 bg-background/75 p-5 text-left shadow-xl shadow-black/10 transition-colors hover:border-foreground/30 hover:bg-background/90 ${
            activeCategory === category.id
              ? "border-foreground/50 bg-background/95 ring-1 ring-foreground/20"
              : ""
          }`}
        >
          <div className="relative w-full space-y-3">
            <div className="text-lg font-semibold text-foreground">{category.label}</div>
            <p
              id={`template-category-${category.id}-description`}
              className="text-sm leading-6 text-muted-foreground"
            >
              {category.description}
            </p>
          </div>
        </button>
      ))}
    </div>
  );
}
