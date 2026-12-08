const path = require("path");
if (process.env.NODE_ENV !== "test") {
    require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });
    const validateEnv = require("./config/validateEnv");
    validateEnv();
}

const express = require("express");
const app = express();
const ejsMate = require("ejs-mate");
const methodOverride = require("method-override");
const cookieParser = require("cookie-parser");
const flash = require("connect-flash");
const passport = require("passport");
const morgan = require("morgan");
const helmet = require("helmet");
const compression = require("compression");

// Logger & DB Connection
const logger = require("./config/logger");
const connectDB = require("./config/db");
const mongoose = require("mongoose");

// Passport & Session configuration imports
const sessionMiddleware = require("./config/session");
const configurePassport = require("./config/passport");

// Custom Error Class & Controller Helpers
const ExpressError = require("./utils/ExpressError.js");
const wrapAsync = require("./utils/wrapAsync.js");
const { getSafeRedirectPath } = require("./utils/safeRedirect.js");
const homeController = require("./controllers/home.js");
const { hasAdminOrDemoPrivilege, isActiveAccount, isLoggedIn, wantsJsonResponse } = require("./middleware.js");

// Router requires
const router_listing = require("./routes/listing.js");
const router_reviews = require("./routes/review.js");
const router_user = require("./routes/user.js");
const router_bookings = require("./routes/booking.js");
const router_host = require("./routes/host.js");
const router_admin = require("./routes/admin.js");
const router_pages = require("./routes/pages.js");
const router_roomShares = require("./routes/roomShare.js");
const router_carPools = require("./routes/carPool.js");
const router_itineraries = require("./routes/itinerary.js");
const router_chat = require("./routes/chat.js");

const secret = process.env.SECRET;

// CSRF Protection Setup
const {
    doubleCsrfProtection,
    generateCsrfToken,
    invalidCsrfTokenError
} = require("./config/csrf");

// View Engine & Static Files configuration
app.set("trust proxy", 1);
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "ejs");
app.engine("ejs", ejsMate);

// HTTP Logging Middleware piped through Winston
const accessLogFormat = process.env.NODE_ENV === "production"
    ? ':remote-addr :method :safe-path :status :res[content-length] - :response-time ms'
    : ':method :safe-path :status :response-time ms';
morgan.token("safe-path", (req) => {
    const path = req.path;
    return /^\/reset-password\//i.test(path) ? "/reset-password/[redacted]" : path;
});
app.use(morgan(accessLogFormat, {
    stream: { write: (message) => logger.info(message.trim()) }
}));

// Compression & Helmet Middleware
app.use(compression());
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: [],
            connectSrc: ["'self'", "https://api.mapbox.com", "https://*.tiles.mapbox.com", "https://events.mapbox.com", "https://api.razorpay.com"],
            scriptSrc: ["'self'", "'unsafe-inline'", "https://api.mapbox.com", "https://cdn.jsdelivr.net", "https://checkout.razorpay.com"],
            scriptSrcAttr: ["'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://api.mapbox.com", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com", "https://fonts.googleapis.com"],
            workerSrc: ["'self'", "blob:"],
            childSrc: ["'self'", "blob:", "https://api.razorpay.com"],
            frameSrc: ["'self'", "https://api.razorpay.com"],
            objectSrc: [],
            imgSrc: ["'self'", "blob:", "data:", "https:"],
            fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
        },
    },
    crossOriginEmbedderPolicy: false,
}));

app.use(express.urlencoded({ extended: true }));
app.use(express.json({
    verify: (req, res, buf) => {
        if (req.originalUrl && req.originalUrl.startsWith("/webhooks/razorpay")) {
            req.rawBody = buf;
        }
    }
}));
app.use(express.static(path.join(__dirname, "public")));
app.use(methodOverride("_method"));
app.use(cookieParser(secret));
app.use(sessionMiddleware);
app.use(flash());
app.use((req, res, next) => {
    if (process.env.NODE_ENV === "test") {
        return next();
    }
    if (req.originalUrl === "/webhooks/razorpay") {
        return next();
    }
    if (req.method === "POST" && req.path === "/internal/itinerary-progress") {
        return next();
    }
    doubleCsrfProtection(req, res, next);
});

// Passport Configuration
app.use(passport.initialize());
app.use(passport.session());
configurePassport(passport);
app.use(isActiveAccount);

// Expose flash messages, CSRF tokens, and current user to locals
app.use((req, res, next) => {
    const isHealthProbe = req.path === "/favicon.ico" || req.path === "/health" || req.path === "/api/health" || req.path === "/ready";
    if (!isHealthProbe && process.env.NODE_ENV !== "test" && req.session && !req.session.csrfInit) {
        req.session.csrfInit = true;
    }
    res.locals.csrfToken = process.env.NODE_ENV === "test" || isHealthProbe ? "mock-csrf-token" : generateCsrfToken(req, res);
    const hasFlashMessages = Boolean(req.session && req.session.flash && Object.keys(req.session.flash).length > 0);
    res.locals.success = hasFlashMessages ? req.flash("success") : [];
    res.locals.error = hasFlashMessages ? req.flash("error") : [];
    res.locals.currUser = req.user || null;
    res.locals.isPrivilegedUser = hasAdminOrDemoPrivilege(req.user);
    res.locals.isAdmin = Boolean(req.user && req.user.role === "admin");
    res.locals.currentPath = req.path || "";
    next();
});

// Favicon handler (prevent 404/500 noise in logs)
app.get("/favicon.ico", (req, res) => res.status(204).end());

// Health check endpoint for deployment monitors
app.get(["/health", "/api/health"], (req, res) => {
    res.status(200).json({ status: "healthy", timestamp: new Date().toISOString() });
});

app.get("/ready", (_req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "unavailable" });
});

// Root redirect & User Dashboard route
app.get("/", (req, res) => res.redirect("/listings"));
app.get("/dashboard", isLoggedIn, wrapAsync(homeController.renderUserDashboard));

// Route mountings
app.use("/listings", router_listing);
app.use("/listings/:id/reviews", router_reviews);
app.use("/", router_bookings);
app.use("/host", router_host);
app.use("/admin", router_admin);
app.use("/", router_roomShares);
app.use("/", router_carPools);
app.use("/", router_itineraries);
app.use("/api/chat", router_chat);
app.use("/", router_pages);
app.use("/", router_user);

// 404 handler
app.all("*", (req, res, next) => {
    next(new ExpressError(404, "Page Not Found"));
});

// CSRF Error Handler
app.use((err, req, res, next) => {
    if (err === invalidCsrfTokenError) {
        logger.warn("Request rejected by CSRF protection.");
        if (wantsJsonResponse(req)) {
            return res.status(403).json({ error: "Session refreshed. Please reload the page and try again." });
        }
        req.flash("error", "Session expired or invalid CSRF token. Please try again.");
        return res.redirect(getSafeRedirectPath(req.get("Referrer"), "/listings"));
    }
    next(err);
});

// General Error Handler
app.use((err, req, res, next) => {
    const statusCode = err.statusCode || err.statuscode || 500;
    const isProduction = process.env.NODE_ENV === "production";
    const publicMessage = statusCode >= 500 && isProduction
        ? "An unexpected error occurred while processing your request."
        : (err.message || "An unexpected error occurred while processing your request.");
    logger.error(`Error ${statusCode}: ${err.message}\n${err.stack}`);
    if (res.headersSent) {
        return next(err);
    }
    if (wantsJsonResponse(req)) {
        return res.status(statusCode).json({ error: publicMessage });
    }
    res.status(statusCode).render("error.ejs", {
        err: {
            statusCode,
            message: publicMessage,
            publicMessage
        }
    });
});

module.exports = app;

if (require.main === module) {
    const port = process.env.PORT || 8080;
    connectDB().then(() => {
        const { startGenerationWorker } = require("./controllers/itinerary");
        const { runReconciliationCycle } = require("./utils/reconcilePayments");
        const worker = startGenerationWorker();
        const reconcileInterval = setInterval(() => {
            runReconciliationCycle().catch((error) => {
                logger.warn(`Scheduled payment reconciliation skipped (${error.name}).`);
            });
        }, 5 * 60 * 1000);
        if (typeof reconcileInterval.unref === "function") reconcileInterval.unref();
        const server = app.listen(port, () => logger.info(`Server Started in: ${port}`));
        const stop = () => {
            clearInterval(worker);
            clearInterval(reconcileInterval);
            server.close(() => mongoose.disconnect());
        };
        process.once("SIGTERM", stop);
        process.once("SIGINT", stop);
    }).catch(async (error) => {
        logger.error(`Core application startup failed (${error.name}).`);
        await mongoose.disconnect();
        process.exitCode = 1;
    });
}
