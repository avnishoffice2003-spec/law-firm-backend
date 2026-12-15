const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const faqItemSchema = new Schema({
    question: {
        type: String,
        trim: true,
        required: true
    },
    answer: {
        type: String,
        trim: true,
        required: true
    }
}, { _id: false });

const postSchema = new Schema({
    title: {
        type: String,
        required: true,
        trim: true
    },
    slug: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        index: true // Ultra-fast URL lookups for SEO
    },
    author: {
        type: String,
        required: true,
        trim: true
    },
    category: {
        type: String,
        required: true,
        trim: true,
        index: true // Fast filtering when user clicks a category
    },
    content: {
        type: String,
        required: true
    },
    seoDescription: {
        type: String,
        trim: true,
        maxlength: 200,
        default: '' // Custom meta description for Google Search, OG & AI Overviews
    },
    imageUrl: {
        type: String,
        default: null // Safely handles posts published without a cover image
    },
    imageAlt: {
        type: String,
        trim: true,
        maxlength: 200,
        default: '' // Descriptive alt text for Google Images SEO & accessibility
    },
    faqs: {
        type: [faqItemSchema],
        default: [] // Future-ready structured FAQ storage for FAQPage JSON-LD
    }
}, {
    timestamps: true // Automatically manages createdAt and updatedAt
});

// CTO Optimization: Pre-sorted indexes for newest-first blog feeds & category filters
postSchema.index({ createdAt: -1 });
postSchema.index({ category: 1, createdAt: -1 });

const Post = mongoose.model('Post', postSchema);
module.exports = Post;
