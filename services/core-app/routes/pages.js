const express = require("express");
const router = express.Router();

const DOC_NAV_TABS = [
    { slug: "help", label: "Help Centre & FAQ", icon: "fa-circle-question" },
    { slug: "cancellation-policy", label: "Cancellation & Refunds", icon: "fa-rotate-left" },
    { slug: "privacy", label: "Privacy & Security", icon: "fa-user-shield" },
    { slug: "terms", label: "Terms & Conduct", icon: "fa-file-contract" }
];

const PAGES = {
    help: {
        slug: "help",
        docRef: "WL-DOC-09 & WL-DOC-10",
        effectiveDate: "November 2026",
        title: "Help Centre, FAQ & Troubleshooting",
        icon: "fa-circle-question",
        subtitle: "Verified step-by-step guidance for Wanderlust accounts, bookings, solo room shares, AI itineraries, hosting, and incident resolution.",
        highlights: [
            { label: "Official Support", value: "support@wanderlust.com" },
            { label: "Email OTP Expiry", value: "10 Minutes (5 req / 15m)" },
            { label: "Checkout Hold Lock", value: "30-Minute Protection" }
        ],
        sections: [
            {
                id: "incident-slas",
                heading: "1. Incident Severity Framework & Response SLAs",
                paragraphs: [
                    "Wanderlust categorizes platform support incidents by traveler and host impact so critical reservation or payment disruptions receive immediate attention."
                ],
                table: {
                    columns: ["Severity", "Examples", "First Response", "Resolution SLA"],
                    rows: [
                        ["Severity 1 (Critical)", "Payment capture failures, double-bookings, server downtime", "< 15 Mins", "< 1 Hour"],
                        ["Severity 2 (High)", "Room-share lock expiration with paid shares, failed refunds", "< 30 Mins", "< 4 Hours"],
                        ["Severity 3 (Medium)", "Email OTP delivery delays, image upload issues", "< 2 Hours", "< 12 Hours"]
                    ]
                }
            },
            {
                id: "troubleshooting",
                heading: "2. Common Diagnostic Workflows",
                paragraphs: [
                    "Before submitting a support ticket, review the self-service checks below for the fastest resolution."
                ],
                bullets: [
                    "Email OTP Not Received or Expired: Check Spam, Junk, and Promotions folders for emails from no-reply@wanderlust.com. OTP codes remain valid for 10 minutes (maximum 5 requests per 15 minutes), or use Google Sign-In for instant access.",
                    "Payment Signature Verification Failed: Do not pay twice immediately. If you closed your browser window right after paying, Razorpay webhooks synchronize booking confirmation asynchronously. Any deducted charge that fails gateway verification is automatically refunded by banking networks within 5–7 business days.",
                    "Room Share 30-Minute Hold Window Expired: Funds from members who already paid remain fully protected—if cancelled, an automated 100% refund is issued. The initiator can click 'Select Stay & Lock Dates' to start a new 30-minute checkout window.",
                    "Date Collision (Dates Grayed Out): Grayed-out dates indicate confirmed stays or active 30-minute checkout holds. Abandoned holds release automatically after 30 minutes.",
                    "Image Upload Failures: Upload photos under 10 MB in JPG, PNG, or WebP format. Convert iOS HEIC files to JPEG prior to uploading.",
                    "AI Itinerary or Chatbot Timeout: AI queries enforce a 12-second timeout; wait 10 seconds and retry if upstream latency occurs."
                ]
            },
            {
                id: "support-ticket",
                heading: "3. Submitting a Support Request",
                paragraphs: [
                    "Email support@wanderlust.com with complete context so our team can resolve booking or refund issues on the first reply."
                ],
                bullets: [
                    "Registered account email address and username",
                    "Booking ID or Room-Share Pool ID",
                    "Razorpay Payment or Refund Transaction ID (if payment-related)",
                    "Timestamp and screenshots of any error message shown"
                ]
            },
            {
                id: "faq-matrix",
                heading: "4. Frequently Asked Questions",
                paragraphs: [
                    "Expand any question below for verified answers across accounts, stay discovery, bookings, room sharing, AI planning, and hosting."
                ],
                faqs: [
                    {
                        q: "How do I sign up and log in without remembering a password?",
                        a: "Register with a unique username, email, and strong password (a 6-digit email OTP valid for 10 minutes is sent immediately), or sign in with one click using Google OAuth. For passwordless login, open the Email OTP login screen, enter your registered email, and authenticate with the 6-digit code. You can also test platform flows instantly via Guest login."
                    },
                    {
                        q: "How do the 18% GST toggle, category filters, and Show Map work?",
                        a: "Use the horizontal category rail (17 categories such as Rooms, Mountains, Iconic Cities, Amazing Pools, Caves, Houseboats, and Yurts) to filter stays, toggle 'Display total after taxes' to preview nightly rates inclusive of 18% GST, or click 'Show map' to switch to the interactive Mapbox cluster map."
                    },
                    {
                        q: "How does Solo Room Sharing and split checkout work?",
                        a: "Solo travelers match using compatibility scores (travel style, gender preferences, sleep schedule, smoking rules, and budget overlap) and coordinate in pool chat. Once a stay is selected, dates lock for 30 minutes and total cost (including 18% GST) is split equally so each accepted traveler pays their share independently. If a partner misses payment and the pool cancels, paid members receive an automatic 100% refund."
                    },
                    {
                        q: "How does the AI Trip Planner build routes, and why is it capped cleanly?",
                        a: "Choose your destination, duration, pace (Relaxed 2–3 stops/day, Balanced 4–5 stops/day, or Packed 6+ stops/day), travel mode, and interests. Each stop is geocoded via Mapbox to render connected route legs and numbered pins, while the 24/7 floating Travel Guide answers policy and destination questions."
                    },
                    {
                        q: "Who can host properties, and when do hosts receive payouts?",
                        a: "Any user with a verified email can list a stay via 'Wanderlust your home', upload photos (auto-optimized via Cloudinary WebP CDN), enable 'Allow Solo Room Sharing', and monitor earnings in the Host Dashboard. Confirmed guest payments are released to the host within 24 hours after guest check-in. Hosts cannot unilaterally delete guest reviews—disputed reviews can be escalated to admin moderation."
                    }
                ]
            }
        ]
    },
    "cancellation-policy": {
        slug: "cancellation-policy",
        docRef: "WL-DOC-07",
        effectiveDate: "November 2026",
        title: "Billing, Indian GST & Automated Refund Policy",
        icon: "fa-rotate-left",
        subtitle: "Server-side pricing formulas, statutory 18% Indian GST itemization, tiered cancellation rules, split-payment safeguards, and automated refund SLAs.",
        highlights: [
            { label: "Tax Transparency", value: "18% Statutory Indian GST" },
            { label: "Hidden Fees", value: "Zero Service or Cleaning Fees" },
            { label: "Refund Speed", value: "UPI 24–48h · Cards 5–7 Days" }
        ],
        sections: [
            {
                id: "pricing-architecture",
                heading: "1. Transparent Backend Pricing & GST",
                paragraphs: [
                    "All nightly tariffs, duration multipliers, and statutory taxes are computed strictly server-side so figures match identically across listing previews, checkout, and printable tax receipts. Wanderlust charges zero hidden platform service fees or cleaning surcharges."
                ],
                formula: "Base Stay Price = Nightly Tariff × Nights  |  Statutory Tax = Base Stay Price × 0.18 (18% Indian GST)  |  Total Payable = Base Stay Price + Statutory Tax",
                table: {
                    columns: ["Nightly Tariff", "Duration", "Base Price", "18% Indian GST", "Total Payable"],
                    rows: [
                        ["₹1,500", "2 Nights", "₹3,000", "₹540", "₹3,540"],
                        ["₹2,800", "3 Nights", "₹8,400", "₹1,512", "₹9,912"],
                        ["₹5,000", "5 Nights", "₹25,000", "₹4,500", "₹29,500"]
                    ]
                }
            },
            {
                id: "payment-methods",
                heading: "2. Supported Payment Methods (Razorpay)",
                paragraphs: [
                    "Checkout transactions run over encrypted HTTPS through Razorpay's PCI-DSS Level 1 compliant gateway with server-side HMAC-SHA256 signature verification."
                ],
                table: {
                    columns: ["Payment Method", "Supported Providers", "Authorization Speed"],
                    rows: [
                        ["UPI", "Google Pay, PhonePe, Paytm, BHIM, Any UPI ID", "Instant (Real-Time)"],
                        ["Cards", "Visa, MasterCard, RuPay, Maestro, Amex", "Instant (3D Secure OTP)"],
                        ["NetBanking", "50+ Indian Banks (SBI, HDFC, ICICI, Axis, etc.)", "Instant Transfer"]
                    ]
                }
            },
            {
                id: "cancellation-tiers",
                heading: "3. Standard Cancellation Policy & Refund Tiers",
                paragraphs: [
                    "Guests can cancel reservations directly from My Bookings prior to check-in. Refunds are triggered programmatically based on how far in advance the cancellation occurs."
                ],
                table: {
                    columns: ["Cancellation Window", "Refund Percentage", "Processing SLA"],
                    rows: [
                        ["> 48 Hours Before Check-in", "100% Full Refund", "Initiated instantly; credited in 5–7 business days"],
                        ["24 to 48 Hours Before Check-in", "50% Partial Refund", "Initiated instantly; credited in 5–7 business days"],
                        ["< 24 Hours / Post Check-in", "0% (Non-refundable)", "Self-service unavailable post check-in; contact support for emergencies"]
                    ]
                },
                bullets: [
                    "Host-Initiated Cancellation: If a host cancels a confirmed reservation, the guest automatically receives a 100% full refund to the original payment method, and support assists with alternative stays."
                ]
            },
            {
                id: "room-share-refunds",
                heading: "4. Room-Share Split Payment Refunds & Tax Invoices",
                paragraphs: [
                    "Shared stays protect early-paying co-travelers against companion dropouts while keeping confirmed group bookings fair."
                ],
                bullets: [
                    "Unconfirmed Pools (30-Minute Lock): If a companion drops out or fails to pay within the 30-minute lock window and the pool is cancelled, all paid members receive an immediate 100% full refund.",
                    "Confirmed Pools: Once all split shares are paid and the stay confirms, standard 48h (100%) / 24–48h (50%) / <24h (0%) tiers apply to each co-traveler's individual split share.",
                    "Banking Settlement Window: UPI refunds typically reflect within 24–48 hours; credit/debit cards and NetBanking reflect within 5–7 business days with a tracked Refund ID.",
                    "Official Tax Invoices: Open My Bookings and select 'View Receipt' to download or print a formal invoice with Booking ID, itemized 18% GST breakdown, Payment ID, and verification QR code."
                ]
            }
        ]
    },
    privacy: {
        slug: "privacy",
        docRef: "WL-DOC-08",
        effectiveDate: "November 2026",
        title: "Security Architecture & Privacy Policy",
        icon: "fa-user-shield",
        subtitle: "How Wanderlust minimizes personal data collection, isolates financial credentials via Razorpay PCI-DSS Level 1, and enforces defensive web security.",
        highlights: [
            { label: "Financial Storage", value: "Zero Card/UPI Storage (PCI-DSS)" },
            { label: "Password & Auth", value: "Salted Bcrypt + 10m OTP" },
            { label: "Session Protection", value: "MongoDB HttpOnly · 7-Day TTL" }
        ],
        sections: [
            {
                id: "data-collected",
                heading: "1. Privacy Policy & Data We Collect",
                paragraphs: [
                    "Wanderlust collects only the minimum operational information necessary for stay reservations, GST billing, host communications, and optional social companion matching."
                ],
                bullets: [
                    "Account Identity: Username, verified email address, optional phone number, bio, and profile avatar.",
                    "Travel Profile (Optional): Travel style, sleep schedule, smoking rule, languages, and preferred companion gender used strictly for Room Share compatibility scoring.",
                    "Booking History: Check-in/check-out dates, guest counts, reservation statuses, special requests, and Razorpay transaction/refund reference IDs.",
                    "Room Share Chat: Messages sent inside shared-stay pools retained for traveler coordination and safety moderation."
                ]
            },
            {
                id: "pci-dss",
                heading: "2. Zero Financial Data Storage (PCI-DSS Compliance)",
                paragraphs: [
                    "Wanderlust never collects, logs, or stores credit/debit card numbers, CVV codes, or UPI PINs on application servers. All payment entry and authentication execute inside Razorpay's PCI-DSS Level 1 compliant infrastructure over HTTPS, with callback verification performed server-side via HMAC-SHA256 signatures."
                ]
            },
            {
                id: "security-layers",
                heading: "3. Authentication & Defensive Web Security Architecture",
                paragraphs: [
                    "Every request path in Wanderlust enforces layered transport, session, CSRF, and rate-limiting controls."
                ],
                table: {
                    columns: ["Security Layer", "Mechanism", "Technical Specification"],
                    rows: [
                        ["Password Storage", "Salted Cryptographic Hashing", "Salted hashes; plain-text passwords are never stored"],
                        ["Email Verification", "Time-Limited OTP", "6-digit numeric OTP with strict 10-minute expiration"],
                        ["OAuth 2.0", "Google Sign-In", "Standard token exchange requesting only public profile & email"],
                        ["HTTP Headers", "Helmet CSP", "Restricts scripts and assets to trusted domains (Mapbox, Cloudinary, Razorpay)"],
                        ["CSRF Defense", "Double-Submit Signed Cookie", "All state-mutating POST, PUT, PATCH, and DELETE requests require valid CSRF tokens"],
                        ["Rate Limiting", "Brute-Force Throttling", "Login capped at 10 attempts / 15 mins; OTP capped at 5 requests / 15 mins"],
                        ["Session Store", "Persistent MongoDB Sessions", "httpOnly, sameSite: 'lax' cookies with 7-day rolling expiration"]
                    ]
                }
            },
            {
                id: "user-rights",
                heading: "4. Role Isolation & User Privacy Rights",
                paragraphs: [
                    "Access controls isolate permissions across Travelers, Hosts, and Platform Administrators so users can only inspect or modify their own bookings, profiles, and listings."
                ],
                bullets: [
                    "Self-Service Profile Controls: Update your bio, contact phone, avatar, password, and travel matching preferences anytime from your Profile page.",
                    "Account Erasure & Tax Compliance: You may request complete account deletion via support@wanderlust.com; historical booking invoices are anonymized where statutory GST tax retention applies."
                ]
            }
        ]
    },
    terms: {
        slug: "terms",
        docRef: "WL-DOC-06",
        effectiveDate: "November 2026",
        title: "Platform Terms of Service & Code of Conduct",
        icon: "fa-file-contract",
        subtitle: "Binding rules governing user accounts, host standards, guest responsibilities, solo room-share conduct, 18% GST billing, and Indian legal jurisdiction.",
        highlights: [
            { label: "Age Requirement", value: "18+ Years Legal Capacity" },
            { label: "Off-Platform Cash", value: "Strictly Prohibited" },
            { label: "Governing Law", value: "Laws of India" }
        ],
        sections: [
            {
                id: "acceptance",
                heading: "1. Preamble, Eligibility & Account Security",
                paragraphs: [
                    "These Terms of Service constitute a binding agreement between you ('User', 'Guest', 'Host') and Wanderlust Travel Technologies. By creating an account, publishing a property, joining a room share or car pool, generating an AI itinerary, or reserving a stay, you agree to these Terms along with our Billing & Refund Policy and Security & Privacy Policy."
                ],
                bullets: [
                    "Eligibility: Users must be at least 18 years old with legal capacity to enter binding contracts and must provide truthful, current registration information.",
                    "Credential Confidentiality: You are responsible for safeguarding your password, active sessions, and 6-digit OTP codes; do not transfer or share accounts with third parties.",
                    "Account Sanctions: Wanderlust reserves the right to suspend or permanently ban accounts engaged in payment fraud, fake listings, harassment, or payment circumvention."
                ]
            },
            {
                id: "host-guest-rules",
                heading: "2. Host Obligations & Guest Responsibilities",
                paragraphs: [
                    "Trust on Wanderlust depends on honest property representation by hosts and respectful stay conduct by guests."
                ],
                bullets: [
                    "Host Warranties: Hosts confirm legal ownership or authorization to lease listed properties, compliance with local safety/building codes, and accurate photos, capacities, and amenities.",
                    "Strict Anti-Circumvention: Hosts must never request offline cash deposits, direct bank transfers, or side payments outside Razorpay checkout. Confirmed stays must be honored at the booked rate.",
                    "Guest Conduct & Occupancy: Guests must follow posted house rules (check-in/out times, quiet hours, pet rules), stay within the property's maxGuests limit, and cover financial responsibility for intentional property damage."
                ]
            },
            {
                id: "community-conduct",
                heading: "3. Solo Room Sharing & Community Code of Conduct",
                paragraphs: [
                    "Shared rooms and car pools require mutual respect among co-travelers. Violations carry immediate moderation enforcement."
                ],
                table: {
                    columns: ["Conduct Principle", "Platform Requirement", "Enforcement Action"],
                    rows: [
                        ["Zero Tolerance Discrimination", "Discrimination based on race, religion, gender, or orientation is prohibited", "Immediate permanent platform ban"],
                        ["Safe Group Chat", "Pool & ride chats must stay free of harassment, abusive speech, or spam", "Message removal & account suspension"],
                        ["Roommate Etiquette", "Co-travelers must honor privacy and agreed smoking/sleep habits", "Negative review & pool removal"]
                    ]
                }
            },
            {
                id: "financial-prohibited",
                heading: "4. Financial Terms, Prohibited Activities & Jurisdiction",
                paragraphs: [
                    "A booking becomes a binding contract once payment verification completes. All reservations include statutory 18% Indian GST itemized before checkout and are subject to our published cancellation tiers (>48h: 100%, 24–48h: 50%, <24h: 0%)."
                ],
                bullets: [
                    "Prohibited Activities: Automated scraping of platform data, unauthorized security/penetration testing, circumventing platform payment gateways to evade taxes/fees, or submitting fraudulent or retaliatory reviews.",
                    "Marketplace Role & Jurisdiction: Wanderlust operates as an online marketplace connecting independent hosts and travelers. These Terms are governed by the laws of India, with exclusive jurisdiction resting in Indian courts."
                ]
            }
        ]
    }
};

Object.entries(PAGES).forEach(([slug, page]) => {
    router.get(`/${slug}`, (req, res) => {
        res.render("pages/info.ejs", {
            page,
            docTabs: DOC_NAV_TABS,
            title: page.title
        });
    });
});

module.exports = router;
