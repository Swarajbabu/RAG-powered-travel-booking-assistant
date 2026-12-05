function getSafeRedirectPath(target, fallback = "/listings") {
    if (typeof target !== "string") return fallback;
    const trimmed = target.trim();
    if (!trimmed || /[\u0000-\u001f\u007f\\]/.test(trimmed)) {
        return fallback;
    }

    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
        return trimmed;
    }

    try {
        const parsed = new URL(trimmed);
        if (!["http:", "https:"].includes(parsed.protocol)) {
            return fallback;
        }
        const allowedOrigins = new Set();
        if (process.env.PUBLIC_APP_ORIGIN) {
            try {
                allowedOrigins.add(new URL(process.env.PUBLIC_APP_ORIGIN).origin);
            } catch {
                // Ignore invalid configured origin.
            }
        }
        if (process.env.NODE_ENV !== "production") {
            const port = process.env.PORT || 8080;
            allowedOrigins.add(`http://localhost:${port}`);
            allowedOrigins.add(`http://127.0.0.1:${port}`);
        }
        if (allowedOrigins.has(parsed.origin)) {
            return `${parsed.pathname}${parsed.search}${parsed.hash}` || fallback;
        }
    } catch {
        return fallback;
    }

    return fallback;
}

module.exports = { getSafeRedirectPath };
