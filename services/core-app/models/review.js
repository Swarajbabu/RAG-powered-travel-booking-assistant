const mongoose = require("mongoose");
const User = require("./user");
const Schema = mongoose.Schema;

const reviewSchema = new Schema({
    comment: String,
    rating: {
        type: Number,
        min: 1,
        max: 5
    },
    createdAt: {
        type: Date,
        default: Date.now,
    },
    author: {
        type: Schema.Types.ObjectId,
        ref: "User"
    }
});

reviewSchema.index({ createdAt: -1 });
reviewSchema.index({ author: 1 });

const Review = mongoose.model("Review",reviewSchema);

module.exports = Review;