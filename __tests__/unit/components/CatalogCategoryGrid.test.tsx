import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { CatalogCategoryGrid } from "@/components/templates/CatalogCategoryGrid";

describe("CatalogCategoryGrid", () => {
  it("selects a category once for mouse and keyboard activation", async () => {
    const onSelectCategory = vi.fn();
    const user = userEvent.setup();
    render(
      <CatalogCategoryGrid
        categories={[
          {
            id: "baseline",
            label: "OpenIntuneBaseline",
            description: "Baseline policies.",
            count: 1,
            helpUrl: "https://github.com/jorgeasaurus/IntuneHydrationKit-WebApp/blob/main/README.md",
          },
        ]}
        activeCategory="all"
        onSelectCategory={onSelectCategory}
      />
    );

    const button = screen.getByRole("button", { name: "Show OpenIntuneBaseline templates" });
    await user.click(button);
    expect(onSelectCategory).toHaveBeenCalledTimes(1);

    button.focus();
    await user.keyboard("{Enter}");
    expect(onSelectCategory).toHaveBeenCalledTimes(2);

    await user.click(button.parentElement!);
    expect(onSelectCategory).toHaveBeenCalledTimes(3);

    const link = screen.getByRole("link", { name: "Learn more about OpenIntuneBaseline" });
    link.addEventListener("click", (event) => event.preventDefault());
    await user.click(link);
    expect(onSelectCategory).toHaveBeenCalledTimes(3);
    expect(onSelectCategory).toHaveBeenCalledWith("baseline");
  });
});
