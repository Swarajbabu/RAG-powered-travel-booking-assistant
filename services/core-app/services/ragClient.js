async function chat({ question, sessionId, history, pageContext, liveContext = null }) {
    const serviceUrl = process.env.RAG_SERVICE_URL;
    const serviceSecret = process.env.RAG_SERVICE_SECRET;
    if (!serviceUrl || !serviceSecret) {
        throw new Error("RAG_SERVICE_URL or RAG_SERVICE_SECRET is not configured.");
    }

    const timeoutMs = Number.parseInt(process.env.RAG_REQUEST_TIMEOUT_MS || "15000", 10);
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
        throw new Error("RAG_REQUEST_TIMEOUT_MS must be a positive integer.");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(`${serviceUrl.replace(/\/$/, "")}/chat`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Service-Secret": serviceSecret
            },
            body: JSON.stringify({
                question,
                sessionId,
                history,
                pageContext,
                ...(liveContext ? { liveContext } : {})
            }),
            signal: controller.signal
        });

        const payload = await response.json();
        if (!response.ok) {
            throw new Error(`RAG service returned HTTP ${response.status}.`);
        }
        return payload;
    } finally {
        clearTimeout(timeout);
    }
}

module.exports = { chat };
