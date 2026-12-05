const mongoose = require("mongoose");
const Listing = require("../models/listing");
const Review = require("../models/review");
const Booking = require("../models/booking");
const ExpressError = require("../utils/ExpressError");

module.exports.createReview = async (req, res) => {
    const { id } = req.params;
    const message = await mongoose.connection.transaction(async (session) => {
        const listing = await Listing.findById(id).session(session);
        if (!listing) throw new ExpressError(404, "Listing Not Found");

        const completedStay = await Booking.exists({
            listing: id,
            guest: req.user._id,
            status: "confirmed",
            checkOut: { $lt: new Date() }
        }).session(session);
        if (!completedStay) return "You can only review stays you have already completed.";

        const existingReview = await Review.exists({
            _id: { $in: listing.reviews },
            author: req.user._id
        }).session(session);
        if (existingReview) return "You have already submitted a review for this listing.";

        const review = new Review({ ...req.body.review, author: req.user._id });
        await review.save({ session });
        listing.reviews.push(review._id);
        await listing.save({ session });
        return null;
    });

    if (message) req.flash("error", message);
    else req.flash("success", "New Review Created!");
    res.redirect(`/listings/${id}`);
};

module.exports.destroyReview = async (req, res) => {
    const { id, reviewId } = req.params;
    await mongoose.connection.transaction(async (session) => {
        const association = await Listing.updateOne(
            { _id: id, reviews: reviewId }, { $pull: { reviews: reviewId } }, { session }
        );
        if (!association.modifiedCount) throw new ExpressError(404, "Review not found for this listing.");
        await Review.deleteOne({ _id: reviewId }, { session });
    });
    req.flash("success", "Review Deleted!");
    res.redirect(`/listings/${id}`);
};
