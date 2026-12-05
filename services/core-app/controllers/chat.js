const { createHmac } = require("node:crypto");
const logger = require("../config/logger");
const ragClient = require("../services/ragClient");
const { buildLiveChatContext } = require("../services/liveChatContext");

function parseHistory(history) {
    if (!Array.isArray(history)) {
        throw new Error("Chat history must be an array.");
    }

    return history
        .slice(-4)
        .filter((turn) => (
            turn
            && (turn.role === "user" || turn.role === "assistant")
            && typeof turn.content === "string"
            && turn.content.trim().length > 0
        ))
        .map((turn) => ({
            role: turn.role,
            content: turn.content.trim().slice(0, 2000)
        }));
}

async function sendMessage(req, res) {
    if (process.env.RAG_CHAT_ENABLED === "false") {
        return res.status(503).json({ error: "The travel assistant is temporarily unavailable." });
    }

    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message) {
        return res.status(400).json({ error: "Enter a message." });
    }
    if (message.length > 2000) {
        return res.status(400).json({ error: "The message must be 2000 characters or fewer." });
    }

    let history;
    try {
        history = parseHistory(req.body.history || []);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }

    const ragServiceUrl = process.env.RAG_SERVICE_URL;
    const ragServiceSecret = process.env.RAG_SERVICE_SECRET;
    if (!ragServiceUrl || !ragServiceSecret) {
        logger.error("RAG chat is missing RAG_SERVICE_URL or RAG_SERVICE_SECRET.");
        return res.status(503).json({ error: "The travel assistant is temporarily unavailable." });
    }

    const pageContext = String(req.body.pageContext || req.originalUrl || "").slice(0, 500);
    let liveContext = null;
    try {
        liveContext = await buildLiveChatContext({
            question: message,
            pageContext,
            user: req.user || null
        });
    } catch (contextError) {
        logger.warn(`Live chat context lookup skipped: ${contextError.message}`);
    }

    try {
        const payload = await ragClient.chat({
            question: message,
            sessionId: req.user && req.sessionID && process.env.SECRET
                ? createHmac("sha256", process.env.SECRET).update(req.sessionID).digest("hex")
                : "anonymous",
            history,
            pageContext,
            audience: req.user && req.user.role === "admin" ? "admin" : "public",
            ...(liveContext ? { liveContext } : {})
        });

        return res.status(200).json(payload);
    } catch (error) {
        if (error.name === "AbortError" || error.name === "TimeoutError") {
            logger.warn("RAG service request timed out.");
        } else {
            logger.error(`RAG service request failed: ${error.message}`);
        }
        return res.status(502).json({
            error: "The travel assistant is temporarily unavailable. Please try again."
        });
    }
}

module.exports = { sendMessage };
