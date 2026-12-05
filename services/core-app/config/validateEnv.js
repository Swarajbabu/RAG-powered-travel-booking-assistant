const requiredEnvVars = [
    "SECRET",
    "MONGODB_ATLAS",
    "CLOUDINARY_CLOUD_NAME",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
    "MAP_TOKEN",
    "RAZORPAY_KEY_ID",
    "RAZORPAY_KEY_SECRET",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_CALLBACK_URL"
];

function validateEnv() {
    const isProd = process.env.NODE_ENV === "production";
    const required = isProd
        ? [...requiredEnvVars, "PUBLIC_APP_ORIGIN", "RAZORPAY_WEBHOOK_SECRET", "SMTP_USER", "SMTP_PASS"]
        : requiredEnvVars;
    const missingVars = required.filter(varName => !process.env[varName]);

    if (missingVars.length > 0) {
        throw new Error(
            `Startup validation failed. The following required environment variables are missing:\n` +
            missingVars.map(v => ` - ${v}`).join("\n") +
            `\nPlease check your .env file or environment configuration.`
        );
    }

    if (isProd && String(process.env.SECRET || "").length < 32) {
        throw new Error("SECRET must be at least 32 characters in production.");
    }

    if (process.env.PUBLIC_APP_ORIGIN) {
        const parsed = new URL(process.env.PUBLIC_APP_ORIGIN);
        const expectedProtocol = isProd ? ["https:"] : ["http:", "https:"];
        if (!expectedProtocol.includes(parsed.protocol) || parsed.username || parsed.password
            || parsed.pathname !== "/" || parsed.search || parsed.hash) {
            throw new Error("PUBLIC_APP_ORIGIN must be the application's public origin.");
        }
    }
}

module.exports = validateEnv;
