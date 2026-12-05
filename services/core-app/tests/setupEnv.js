Object.assign(process.env, {
    NODE_ENV: "test",
    SECRET: "test-session-secret",
    GOOGLE_CLIENT_ID: "test-google-client",
    GOOGLE_CLIENT_SECRET: "test-google-secret",
    GOOGLE_CALLBACK_URL: "http://127.0.0.1:8080/auth/google/callback",
    MAP_TOKEN: "test-mapbox-token",
    CLOUDINARY_CLOUD_NAME: "test-cloud",
    CLOUDINARY_API_KEY: "test-cloud-key",
    CLOUDINARY_API_SECRET: "test-cloud-secret",
    RAZORPAY_KEY_ID: "rzp_test_local",
    RAZORPAY_KEY_SECRET: "test-razorpay-secret",
    RAZORPAY_WEBHOOK_SECRET: "test-webhook-secret"
});
