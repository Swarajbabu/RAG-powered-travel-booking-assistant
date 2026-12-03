(() => {
    const grid = document.querySelector("[data-rec-grid]");
    const tabButtons = Array.from(document.querySelectorAll("[data-rec-filter]"));
    const cards = Array.from(document.querySelectorAll("[data-rec-grid] [data-rec-category]"));
    const statusEl = document.querySelector("[data-rec-status]");

    if (!grid || !tabButtons.length || !cards.length) return;

    let activeCategory = "all";

    function applyFilter(nextCategory) {
        activeCategory = nextCategory || "all";

        let visiblePosition = 0;
        cards.forEach((card) => {
            const isVisible = activeCategory === "all" || card.dataset.recCategory === activeCategory;
            card.hidden = !isVisible;
            if (isVisible) {
                visiblePosition += 1;
                card.dataset.recPos = String(visiblePosition);
            } else {
                delete card.dataset.recPos;
            }
        });

        grid.dataset.recCount = String(visiblePosition);

        if (statusEl) {
            statusEl.textContent = `Showing ${visiblePosition} ${visiblePosition === 1 ? "recommendation" : "recommendations"}`;
        }

        tabButtons.forEach((button) => {
            const isSelected = button.dataset.recFilter === activeCategory;
            button.classList.toggle("is-active", isSelected);
            button.classList.remove("is-default");
            button.setAttribute("aria-pressed", String(isSelected));
        });
    }

    tabButtons.forEach((button) => {
        button.addEventListener("click", () => {
            const category = button.dataset.recFilter || "all";
            if (category === "all") {
                applyFilter("all");
                return;
            }
            applyFilter(activeCategory === category ? "all" : category);
        });
    });
})();
