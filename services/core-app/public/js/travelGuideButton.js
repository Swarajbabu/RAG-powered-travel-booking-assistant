document.addEventListener("DOMContentLoaded", () => {
    const button = document.getElementById("travel-guide-button");
    const panel = document.getElementById("travel-guide-panel");
    const closeButton = document.getElementById("travel-guide-close");
    const clearButton = document.getElementById("travel-guide-clear");
    const form = document.getElementById("travel-guide-form");
    const input = document.getElementById("travel-guide-input");
    const sendButton = document.getElementById("travel-guide-send");
    const messages = document.getElementById("travel-guide-messages");
    const promptsContainer = document.getElementById("travel-guide-prompts");

    if (!button || !panel || !closeButton || !clearButton || !form || !input || !sendButton || !messages) {
        return;
    }

    let history = [];
    let isSending = false;
    let revealVersion = 0;

    function prefersReducedMotion() {
        return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }

    function appendInlineFormatting(container, text, options = {}) {
        let source = String(text || "");
        if (options.highlightLeadingLabel && !source.startsWith("**")) {
            const labelMatch = source.match(/^([A-Za-z0-9][^:]{1,42}:)(\s+.+)$/);
            if (labelMatch) {
                const labelEl = document.createElement("strong");
                labelEl.textContent = labelMatch[1];
                container.append(labelEl);
                source = labelMatch[2];
            }
        }

        const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
        source.split(pattern).forEach((part) => {
            if (!part) return;
            if (part.startsWith("**") && part.endsWith("**")) {
                const strong = document.createElement("strong");
                strong.textContent = part.slice(2, -2);
                container.append(strong);
            } else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
                const code = document.createElement("code");
                code.className = "travel-guide-inline-code";
                code.textContent = part.slice(1, -1);
                container.append(code);
            } else {
                container.append(document.createTextNode(part));
            }
        });
    }

    function appendFormattedText(container, text) {
        const lines = String(text || "").replace(/\r/g, "").split("\n");
        let currentList = null;
        let currentListType = null;

        function ensureList(type) {
            if (currentList && currentListType === type) return currentList;
            currentList = document.createElement(type);
            currentList.className = type === "ol"
                ? "travel-guide-answer-list travel-guide-answer-list--ordered"
                : "travel-guide-answer-list";
            currentListType = type;
            container.append(currentList);
            return currentList;
        }

        lines.forEach((line) => {
            const trimmed = line.trim();
            if (!trimmed) {
                currentList = null;
                currentListType = null;
                return;
            }

            const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
            const standaloneBoldHeading = !headingMatch && trimmed.match(/^\*\*([^*]{2,60})\*\*:?$/);
            if (headingMatch || standaloneBoldHeading) {
                currentList = null;
                currentListType = null;
                const heading = document.createElement("h4");
                heading.className = "travel-guide-answer-heading";
                heading.textContent = headingMatch ? headingMatch[1] : standaloneBoldHeading[1];
                container.append(heading);
                return;
            }

            const unorderedMatch = trimmed.match(/^(?:[-*]|•)\s+(.+)$/);
            if (unorderedMatch) {
                const list = ensureList("ul");
                const item = document.createElement("li");
                appendInlineFormatting(item, unorderedMatch[1], { highlightLeadingLabel: true });
                list.append(item);
                return;
            }

            const orderedMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
            if (orderedMatch) {
                const list = ensureList("ol");
                const item = document.createElement("li");
                appendInlineFormatting(item, orderedMatch[1], { highlightLeadingLabel: true });
                list.append(item);
                return;
            }

            currentList = null;
            currentListType = null;
            const paragraph = document.createElement("p");
            paragraph.className = "travel-guide-answer-paragraph";
            appendInlineFormatting(paragraph, trimmed);
            container.append(paragraph);
        });
    }

    function appendMessage(role, text, options = {}) {
        const message = document.createElement("article");
        message.className = `travel-guide-message travel-guide-message-${role}`;
        if (options.isError) message.classList.add("travel-guide-message--error");

        const header = document.createElement("div");
        header.className = "travel-guide-message-meta";

        const label = document.createElement("strong");
        label.textContent = role === "user" ? "You" : "Wanderlust AI";
        header.append(label);

        if (role === "assistant" && options.showCopy) {
            const copyBtn = document.createElement("button");
            copyBtn.type = "button";
            copyBtn.className = "travel-guide-copy-btn";
            copyBtn.setAttribute("aria-label", "Copy answer");
            copyBtn.innerHTML = '<i class="fa-regular fa-copy" aria-hidden="true"></i><span>Copy</span>';
            copyBtn.addEventListener("click", async () => {
                const rawText = message.dataset.rawAnswer || message.querySelector(".travel-guide-message-content")?.textContent || "";
                if (!rawText) return;
                try {
                    await navigator.clipboard.writeText(rawText);
                    copyBtn.innerHTML = '<i class="fa-solid fa-check" aria-hidden="true"></i><span>Copied</span>';
                    window.setTimeout(() => {
                        copyBtn.innerHTML = '<i class="fa-regular fa-copy" aria-hidden="true"></i><span>Copy</span>';
                    }, 1800);
                } catch {
                    // Clipboard permission denied; leave button intact.
                }
            });
            header.append(copyBtn);
        }

        const content = document.createElement("div");
        content.className = "travel-guide-message-content";
        if (role === "assistant" && text && !options.plain) {
            appendFormattedText(content, text);
        } else if (text) {
            content.textContent = text;
        }

        message.append(header, content);
        if (text) message.dataset.rawAnswer = text;

        if (options.retryMessage) {
            const retryBtn = document.createElement("button");
            retryBtn.type = "button";
            retryBtn.className = "travel-guide-retry-btn";
            retryBtn.innerHTML = '<i class="fa-solid fa-rotate-right" aria-hidden="true"></i><span>Try again</span>';
            retryBtn.addEventListener("click", () => {
                if (isSending) return;
                message.remove();
                submitQuestion(options.retryMessage, { skipUserEcho: true });
            });
            message.append(retryBtn);
        }

        messages.append(message);
        messages.scrollTop = messages.scrollHeight;
        return message;
    }

    function appendLoadingMessage() {
        const message = document.createElement("article");
        message.className = "travel-guide-message travel-guide-message-assistant travel-guide-loading";
        message.setAttribute("aria-label", "Searching Wanderlust documents");

        const header = document.createElement("div");
        header.className = "travel-guide-message-meta";
        const label = document.createElement("strong");
        label.textContent = "Wanderlust AI";
        header.append(label);

        const content = document.createElement("div");
        content.className = "travel-guide-message-content travel-guide-typing-row";
        content.innerHTML = '<span class="travel-guide-typing" aria-hidden="true"><span></span><span></span><span></span></span><span>Searching Wanderlust docs</span>';

        message.append(header, content);
        messages.append(message);
        messages.scrollTop = messages.scrollHeight;
        return message;
    }

    function cleanSourceName(sourceTitle) {
        return String(sourceTitle || "Wanderlust guide")
            .replace(/^\d+\.\s*/, "")
            .replace(/\.pdf$/i, "")
            .replace(/_/g, " ")
            .replace(/\b\w/g, (letter) => letter.toUpperCase());
    }

    function appendSources(sources) {
        if (!Array.isArray(sources) || sources.length === 0) return;

        const details = document.createElement("details");
        details.className = "travel-guide-sources";

        const summary = document.createElement("summary");
        summary.innerHTML = `<i class="fa-solid fa-book-open" aria-hidden="true"></i><span>Sources (${sources.length})</span>`;

        const sourceList = document.createElement("div");
        sourceList.className = "travel-guide-source-list";

        sources.forEach((source) => {
            const item = document.createElement("span");
            item.className = "travel-guide-source";
            item.title = `${source.title || "Source"}, page ${source.page || "?"}`;

            const titleSpan = document.createElement("span");
            titleSpan.className = "travel-guide-source-title";
            titleSpan.textContent = cleanSourceName(source.title);
            item.append(titleSpan);

            if (source.page !== undefined && source.page !== null && source.page !== "") {
                const pageSpan = document.createElement("span");
                pageSpan.className = "travel-guide-source-page";
                pageSpan.textContent = `p. ${source.page}`;
                item.append(pageSpan);
            }
            sourceList.append(item);
        });

        details.append(summary, sourceList);
        messages.append(details);
        messages.scrollTop = messages.scrollHeight;
    }

    function revealAssistantAnswer(message, text) {
        const content = message.querySelector(".travel-guide-message-content");
        if (!content) return Promise.resolve();

        const raw = String(text || "").trim();
        message.dataset.rawAnswer = raw;

        if (prefersReducedMotion()) {
            content.replaceChildren();
            appendFormattedText(content, raw);
            messages.scrollTop = messages.scrollHeight;
            return Promise.resolve();
        }

        const words = raw
            .replace(/\r/g, "")
            .replace(/^#{1,6}\s+/gm, "")
            .replace(/\*\*([^*]+)\*\*/g, "$1")
            .split(/(\s+)/)
            .filter((part) => part.length > 0);

        content.textContent = "";
        const currentVersion = ++revealVersion;

        return new Promise((resolve) => {
            let index = 0;
            const timer = window.setInterval(() => {
                if (currentVersion !== revealVersion) {
                    window.clearInterval(timer);
                    resolve();
                    return;
                }

                content.textContent += words[index] || "";
                index += 1;
                messages.scrollTop = messages.scrollHeight;

                if (index >= words.length) {
                    window.clearInterval(timer);
                    content.replaceChildren();
                    appendFormattedText(content, raw);
                    messages.scrollTop = messages.scrollHeight;
                    resolve();
                }
            }, 22);
        });
    }

    function setOpen(open) {
        if (!open) revealVersion += 1;
        panel.hidden = !open;
        button.setAttribute("aria-expanded", String(open));
        if (open) {
            input.focus();
        } else {
            button.focus();
        }
    }

    function resetConversation() {
        revealVersion += 1;
        history = [];
        messages.replaceChildren();
        if (promptsContainer) promptsContainer.hidden = false;
        appendMessage("assistant", "Ask me about listings, bookings, room sharing, host rules, or Wanderlust policies.");
        if (!panel.hidden) input.focus();
    }

    async function submitQuestion(messageText, options = {}) {
        const message = String(messageText || "").trim();
        if (!message || isSending) return;

        isSending = true;
        input.value = "";
        input.disabled = true;
        sendButton.disabled = true;
        if (promptsContainer) promptsContainer.hidden = true;
        if (!options.skipUserEcho) {
            appendMessage("user", message, { plain: true });
        }

        const loadingMessage = appendLoadingMessage();
        const csrfInput = form.querySelector('[name="_csrf"]');

        try {
            const response = await fetch("/api/chat", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-CSRF-Token": csrfInput?.value || ""
                },
                body: JSON.stringify({
                    message,
                    history,
                    pageContext: window.location.pathname
                })
            });

            const payload = await response.json().catch(() => null);
            loadingMessage.remove();

            if (!response.ok) {
                appendMessage("assistant", payload?.error || "The travel assistant could not answer right now.", {
                    isError: true,
                    retryMessage: message
                });
                return;
            }

            const answerMessage = appendMessage("assistant", "", { showCopy: true });
            await revealAssistantAnswer(answerMessage, payload.answer);
            appendSources(payload.sources);

            history = history.concat([
                { role: "user", content: message },
                { role: "assistant", content: payload.answer }
            ]).slice(-4);
        } catch (error) {
            loadingMessage.remove();
            appendMessage("assistant", "The travel assistant could not answer right now. Please try again.", {
                isError: true,
                retryMessage: message
            });
        } finally {
            isSending = false;
            input.disabled = false;
            sendButton.disabled = false;
            if (!panel.hidden) input.focus();
        }
    }

    button.addEventListener("click", () => setOpen(panel.hidden));
    closeButton.addEventListener("click", () => setOpen(false));
    clearButton.addEventListener("click", resetConversation);

    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !panel.hidden) {
            setOpen(false);
        }
    });

    document.querySelectorAll("[data-travel-guide-prompt]").forEach((promptButton) => {
        promptButton.addEventListener("click", () => {
            const promptText = promptButton.dataset.travelGuidePrompt || "";
            submitQuestion(promptText);
        });
    });

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        await submitQuestion(input.value);
    });

    resetConversation();
});
