(() => {
    const tabButtons = Array.from(document.querySelectorAll("[data-rec-filter]"));
    const cards = Array.from(document.querySelectorAll("[data-rec-grid] [data-rec-category]"));
    const resetButton = document.querySelector("[data-rec-reset]");

    if (!tabButtons.length || !cards.length) return;

    let activeCategory = null;

    function applyFilter(nextCategory) {
        activeCategory = nextCategory;

        cards.forEach((card) => {
            card.hidden = activeCategory !== null && card.dataset.recCategory !== activeCategory;
        });

        tabButtons.forEach((button, index) => {
            const isSelected = activeCategory !== null && button.dataset.recFilter === activeCategory;
            button.classList.toggle("is-active", isSelected);
            button.classList.toggle("is-default", activeCategory === null && index === 0);
            button.setAttribute("aria-pressed", String(isSelected));
        });

        if (resetButton) {
            resetButton.hidden = activeCategory === null;
        }
    }

    tabButtons.forEach((button) => {
        button.addEventListener("click", () => {
            const category = button.dataset.recFilter || null;
            applyFilter(activeCategory === category ? null : category);
        });
    });

    if (resetButton) {
        resetButton.addEventListener("click", () => applyFilter(null));
    }
})();
