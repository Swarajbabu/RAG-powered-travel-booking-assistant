const express = require("express");
const router = express.Router({ mergeParams: true });

const wrapAsync = require("../utils/wrapAsync");              // wrapErr
const { isLoggedIn, isOwner, validateListing, isEmailVerified } = require("../middleware.js");
const listingController = require("../controllers/listing.js");

const multer = require('multer');                   // File uploed we need to use
const { storage } = require("../cloudconfig.js");     // cloude connection to store images
const { getSafeRedirectPath } = require("../utils/safeRedirect.js");
const ALLOWED_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024, files: 10 }, // 5MB limit, max 10 files
    fileFilter: (_req, file, cb) => {
        if (ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype)) {
            return cb(null, true);
        }
        const err = new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname);
        err.code = "INVALID_FILE_TYPE";
        return cb(err);
    }
});

// Middleware to handle file upload errors (e.g., file size, too many files)
// Explanation : The handleUpload function is used to handle file upload errors (e.g., file size).
// Listings support 3-10 gallery images, uploaded via the "listing[images]" multi-file input.
const handleUpload = (req, res, next) => {
    upload.array('listing[images]', 10)(req, res, (err) => {
        if (err) {
            const safeBack = getSafeRedirectPath(req.get("Referrer"), "/listings");
            if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
                req.flash("error", "One of the images exceeds the 5MB limit. Please upload smaller images.");
                return res.redirect(safeBack);
            }
            if (err instanceof multer.MulterError && err.code === 'INVALID_FILE_TYPE') {
                req.flash("error", "Only PNG, JPG, JPEG, and WEBP image files are allowed.");
                return res.redirect(safeBack);
            }
            if (err instanceof multer.MulterError && (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT')) {
                req.flash("error", "You can upload a maximum of 10 images per listing.");
                return res.redirect(safeBack);
            }
            return next(err);
        }
        next();
    });
};

router.route("/")
    .get(wrapAsync(listingController.index))
    .post(
        isLoggedIn,
        isEmailVerified,
        handleUpload,
        validateListing,
        wrapAsync(listingController.createListing)
    );                                              // Creating the listing route

// New root or create
router.get("/new", isLoggedIn, isEmailVerified, listingController.renderNewForm);

router.route("/:id")
    .get(wrapAsync(listingController.showListing))                                          // Show Route of perticular id
    .put(
        isLoggedIn,
        isOwner,
        handleUpload,
        validateListing,
        wrapAsync(listingController.updateListing)
    )  // Edit root or update
    .delete(isLoggedIn, isOwner, wrapAsync(listingController.destroyListing));              // Delete root

router.route("/:id/edit")
    .get(isLoggedIn, isOwner, wrapAsync(listingController.renderEditForm));

module.exports = router;

