const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const { CloudinaryStorage } = require('multer-storage-cloudinary');
const cloudinary = require('cloudinary').v2;
const marked = require('marked');
const NodeCache = require('node-cache');
const rateLimit = require('express-rate-limit');

// Models
const Post = require('./post');
const Feedback = require('./models/feedback');
const Job = require('./models/job');

const app = express();
const PORT = process.env.PORT || 3000;

// CRITICAL FOR RENDER: Trust reverse proxy so rate-limit reads real client IPs
app.set('trust proxy', 1);

// Canonical non-www .com domains (100% synced with frontend canonicals, robots.txt & Netlify)
const SITE_URL = (process.env.SITE_URL || 'https://lawwheelsservices.com').replace(/\/+$/, '');
const AVNISH_URL = 'https://avnish.lawwheelsservices.com';

// Real static page last-modified date (update only when static pages actually change)
const STATIC_LASTMOD = '2026-12-29';

// ==========================================
// 1. PERFORMANCE CACHE & SECURITY LIMITERS
// ==========================================
const cache = new NodeCache({ stdTTL: 600 });

const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 150,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests from this IP, please try again later.' }
});

const formLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many submissions, please try again after an hour.' }
});

// ==========================================
// 2. CORS & SECURITY CONFIGURATION
// ==========================================
const whitelist = [
    'https://lawwheelsservices.com',
    'https://www.lawwheelsservices.com',
    'https://avnish.lawwheelsservices.com',
    // Keep legacy .co.in origins during 30-day migration window so cached sessions never fail
    'https://lawwheelsservices.co.in',
    'https://www.lawwheelsservices.co.in',
    'https://avnish.lawwheelsservices.co.in',
    'https://avnish.lawwheelservices.co.in',
    'https://peppy-klepon-999ed1.netlify.app',
    'http://127.0.0.1:5500',
    'http://localhost:5500',
    'http://localhost:3000'
];

const corsOptions = {
    origin: function (origin, callback) {
        if (!origin || whitelist.indexOf(origin) !== -1) {
            callback(null, true);
        } else {
            callback(new Error('Not allowed by CORS'));
        }
    }
};

app.use(cors(corsOptions));
// 2mb limit prevents failures on rich SunEditor articles with pasted MS Word tables
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    next();
});

// ==========================================
// 3. CLOUDINARY & MULTER CONFIG
// ==========================================
cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

const storage = new CloudinaryStorage({
    cloudinary: cloudinary,
    params: {
        folder: 'law-firm-blog',
        allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
        transformation: [{ width: 1200, crop: 'limit', quality: 'auto', fetch_format: 'auto' }]
    }
});
const upload = multer({ storage: storage });

// ==========================================
// 4. DATABASE CONNECTION
// ==========================================
let dbURI = process.env.MONGO_URI || process.env.DB_URI || process.env.dbURI;

if (dbURI) {
    dbURI = dbURI.trim().replace(/^["']|["']$/g, '');
}

if (!dbURI || (!dbURI.startsWith('mongodb://') && !dbURI.startsWith('mongodb+srv://'))) {
    console.error('MONGODB CRASH PREVENTED: Invalid URL Scheme Detected!');
    process.exit(1);
}

mongoose.connect(dbURI)
    .then(() => {
        console.log('Successfully connected to LWS MongoDB Cluster!');
        app.listen(PORT, () => console.log(`LWS Backend running on port ${PORT} | SITE_URL=${SITE_URL}`));
    })
    .catch(err => {
        console.error('MONGODB CONNECTION FAILED:', err.message);
        process.exit(1);
    });

// ==========================================
// HELPERS (WORD-BOUNDARY SLUGS + FAQ EXTRACTOR + SAFE RENDER)
// ==========================================

// Word-boundary slugifier (up to 110 chars — never chops words in half)
const slugify = text => {
    const clean = String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .trim()
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-');
    if (clean.length <= 110) return clean.replace(/^-+|-+$/g, '');
    const cut = clean.slice(0, 110);
    const lastDash = cut.lastIndexOf('-');
    return (lastDash > 20 ? cut.slice(0, lastDash) : cut).replace(/^-+|-+$/g, '');
};

// Generates clean SEO slugs without Date.now() timestamp (appends -2, -3 only if duplicate)
const generateUniqueSlug = async (titleOrCustomSlug, Model, fallback = 'legal-insight') => {
    const baseSlug = slugify(titleOrCustomSlug) || fallback;
    let slug = baseSlug;
    let counter = 2;
    while (await Model.exists({ slug })) {
        slug = `${baseSlug}-${counter}`;
        counter++;
    }
    return slug;
};

// Safely renders both new SunEditor HTML (preserving tables) and legacy Markdown posts
const renderPostContent = (raw) => {
    const str = String(raw || '').trim();
    if (!str) return '';
    if (/^<(p|div|h[1-6]|table|ul|ol|blockquote|section|article|figure)\b/i.test(str)) {
        return str;
    }
    return marked.parse(str);
};

const stripHtml = (html) => String(html || '').replace(/<[^>]*>?/gm, '').replace(/\s+/g, ' ').trim();

const escapeHtml = (str) => String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const escapeRegex = (str) => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Auto-extracts structured Q&As from <h3>Question?</h3><p>Answer</p> blocks for Google AEO/GEO FAQPage Schema
const extractFaqsFromHtml = (html) => {
    const faqs = [];
    const regex = /<h[34][^>]*>([\s\S]*?)<\/h[34]>\s*<p[^>]*>([\s\S]*?)<\/p>/gi;
    let match;
    while ((match = regex.exec(String(html || ''))) !== null && faqs.length < 10) {
        const q = stripHtml(match[1]).replace(/^\d+[\.)]\s*/, '').trim();
        const a = stripHtml(match[2]).trim();
        if (q.endsWith('?') && q.length >= 15 && a.length >= 25) {
            faqs.push({
                '@type': 'Question',
                'name': q,
                'acceptedAnswer': {
                    '@type': 'Answer',
                    'text': a
                }
            });
        }
    }
    return faqs;
};

// Lightweight Keep-Alive Health Check (Use with UptimeRobot / cron-job.org)
app.get('/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        service: 'LWS Backend',
        siteUrl: SITE_URL,
        mode: 'domestic-and-global-seo',
        version: 'final-com-seo-aeo-geo',
        timestamp: new Date().toISOString()
    });
});

// ==========================================
// 5. DYNAMIC XML SITEMAP (GOOGLE-COMPLIANT LASTMOD + CLEAN .COM URLS)
// ==========================================
app.get('/sitemap.xml', async (req, res) => {
    try {
        const cacheKey = 'xml_sitemap_v5_final_com';
        let xml = cache.get(cacheKey);

        if (!xml) {
            const posts = await Post.find().select('slug createdAt updatedAt').sort({ createdAt: -1 });
            const latestPostDate = posts.length > 0 && (posts[0].updatedAt || posts[0].createdAt)
                ? new Date(posts[0].updatedAt || posts[0].createdAt).toISOString().split('T')[0]
                : STATIC_LASTMOD;

            const staticPages = [
                { path: '/', priority: '1.0', changefreq: 'weekly', lastmod: latestPostDate },
                { path: '/services', priority: '0.95', changefreq: 'weekly', lastmod: STATIC_LASTMOD },
                { path: '/nri-desk', priority: '0.95', changefreq: 'weekly', lastmod: STATIC_LASTMOD },
                { path: '/calculator', priority: '0.90', changefreq: 'monthly', lastmod: STATIC_LASTMOD },
                { path: '/about', priority: '0.85', changefreq: 'monthly', lastmod: STATIC_LASTMOD },
                { path: '/store', priority: '0.85', changefreq: 'monthly', lastmod: STATIC_LASTMOD },
                { path: '/blog', priority: '0.90', changefreq: 'daily', lastmod: latestPostDate },
                { path: '/testimonials', priority: '0.80', changefreq: 'weekly', lastmod: STATIC_LASTMOD },
                { path: '/useful-links', priority: '0.80', changefreq: 'monthly', lastmod: STATIC_LASTMOD },
                { path: '/careers', priority: '0.80', changefreq: 'weekly', lastmod: STATIC_LASTMOD },
                { path: '/contact', priority: '0.90', changefreq: 'monthly', lastmod: STATIC_LASTMOD }
            ];

            xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
            xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

            staticPages.forEach(page => {
                xml += `  <url>\n`;
                xml += `    <loc>${SITE_URL}${page.path}</loc>\n`;
                xml += `    <lastmod>${page.lastmod}</lastmod>\n`;
                xml += `    <changefreq>${page.changefreq}</changefreq>\n`;
                xml += `    <priority>${page.priority}</priority>\n`;
                xml += `  </url>\n`;
            });

            posts.forEach(post => {
                if (post.slug) {
                    const lastMod = (post.updatedAt || post.createdAt)
                        ? new Date(post.updatedAt || post.createdAt).toISOString().split('T')[0]
                        : STATIC_LASTMOD;
                    xml += `  <url>\n`;
                    xml += `    <loc>${SITE_URL}/blog/${encodeURIComponent(post.slug)}</loc>\n`;
                    xml += `    <lastmod>${lastMod}</lastmod>\n`;
                    xml += `    <changefreq>monthly</changefreq>\n`;
                    xml += `    <priority>0.85</priority>\n`;
                    xml += `  </url>\n`;
                }
            });

            xml += `</urlset>`;
            cache.set(cacheKey, xml, 600);
        }

        res.set('Content-Type', 'application/xml; charset=utf-8');
        res.set('Cache-Control', 'public, max-age=600');
        res.status(200).send(xml);
    } catch (error) {
        console.error('Sitemap generation error:', error);
        res.status(500).end();
    }
});

// ==========================================
// 6. FULL SSR BLOG ROUTING (DOMESTIC + GLOBAL SEO, AUTO-FAQ AEO, SMART CTAs & VIRAL SHARE)
// ==========================================
app.get('/blog/:slug', apiLimiter, async (req, res) => {
    try {
        const cleanSlug = encodeURIComponent(req.params.slug);
        const cleanCanonicalUrl = `${SITE_URL}/blog/${cleanSlug}`;
        const cacheKey = `ssr_blog_v6_final_com_${req.params.slug}`;
        let htmlTemplate = cache.get(cacheKey);

        if (!htmlTemplate) {
            const post = await Post.findOne({ slug: req.params.slug });

            if (!post) {
                return res.status(404).send(`<!DOCTYPE html>
                <html lang="en">
                <head>
                    <meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
                    <meta name="robots" content="noindex, nofollow">
                    <title>Publication Not Found | Law Wheels Services LLP</title>
                    <style>body{font-family:system-ui,sans-serif;background:#F8F9FA;color:#0B132B;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:20px}.box{max-width:480px;background:#fff;padding:40px;border-radius:8px;border-top:4px solid #C5A059;box-shadow:0 12px 30px rgba(11,19,43,.08)}a{display:inline-block;margin-top:18px;background:#0B132B;color:#DFC07D;padding:10px 22px;border-radius:5px;text-decoration:none;font-weight:700}</style>
                </head>
                <body><div class="box"><h1>404 — Publication Not Found</h1><p>This legal briefing may have been moved or removed.</p><a href="${SITE_URL}/blog">Return to Legal Insights</a></div></body>
                </html>`);
            }

            const parsedContent = renderPostContent(post.content);
            const plainText = stripHtml(parsedContent);
            const fallbackDesc = plainText.length > 155 ? plainText.substring(0, 155).trim() + '...' : plainText;
            const customSeoDesc = post.seoDescription && String(post.seoDescription).trim();
            const plainTextDesc = customSeoDesc || fallbackDesc;
            const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
            const readTimeMins = Math.max(1, Math.ceil(wordCount / 200));

            const rawTitle = post.title || 'Legal Publication';
            const rawAuthor = post.author || 'Adv. Avnish Sharma';
            const rawCategory = post.category ? String(post.category).replace(/-/g, ' ').trim() : 'Property & Real Estate';
            const categoryUrlParam = encodeURIComponent(rawCategory.replace(/\s+/g, '-'));
            const categoryHref = `${SITE_URL}/category?name=${categoryUrlParam}`;

            const safeTitle = escapeHtml(rawTitle);
            const safeDesc = escapeHtml(plainTextDesc);
            const safeAuthor = escapeHtml(rawAuthor);
            const safeCategory = escapeHtml(rawCategory);
            const safeImageAlt = escapeHtml((post.imageAlt && String(post.imageAlt).trim()) || rawTitle);
            const fullTitle = `${safeTitle} | Law Wheels Services LLP`;

            const imageUrl = post.imageUrl || `${SITE_URL}/lwslogo.png`;
            const safeImageUrl = escapeHtml(imageUrl);
            const publishDate = post.createdAt ? new Date(post.createdAt).toISOString() : new Date().toISOString();
            const modifiedDate = post.updatedAt ? new Date(post.updatedAt).toISOString() : publishDate;
            const displayDate = post.createdAt
                ? new Date(post.createdAt).toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' })
                : 'Recent Publication';

            // Author E-E-A-T mapping
            const isAvnish = /avnish/i.test(rawAuthor);
            const isSurender = /surender/i.test(rawAuthor);
            const authorUrl = isAvnish
                ? `${AVNISH_URL}/leadership`
                : isSurender
                    ? `${SITE_URL}/about#surender-sharma`
                    : `${SITE_URL}/about`;
            const authorJobTitle = isAvnish
                ? 'Advocate & Practicing Company Secretary (ACS), Founder & Designated Partner'
                : isSurender
                    ? 'Advocate (LL.B., LL.M., B.Com.), Co-Founder'
                    : 'Legal Author, Law Wheels Services LLP';

            // Contextual Conversion CTA Routing (NRI vs Corporate CS Wing vs Real Estate)
            const isNriPost = /\b(nri|fema|15cb|15ca|197|repatriat|overseas|poa|non-resident|nro|nre|oci)\b/i.test(`${rawCategory} ${rawTitle}`);
            const isCorporatePost = /\b(corporate|startup|fdi|rbi|mca|secretarial|company secretary|incorporation)\b/i.test(rawCategory);

            let ctaHeading = 'Require Legal Counsel on This Matter?';
            let ctaBody = 'Engage Law Wheels Services LLP for 30-Year Title Due Diligence, Sale Deed Registration, Noida/GNIDA/YEIDA Authority Compliances, UP-RERA, or Global NRI Tax &amp; FEMA Advisory.';
            let ctaPrimaryHref = `${SITE_URL}/contact`;
            let ctaPrimaryLabel = 'Schedule Consultation';

            if (isNriPost) {
                ctaHeading = 'Managing Indian Property from the US, UAE, UK, Canada, Singapore or Australia?';
                ctaBody = 'Our dedicated Global NRI Help Desk executes Embassy-attested POA property transfers, Section 197 Lower TDS Certificates, Commercial Rent GST, and FEMA Form 15CB/15CA NRO-to-NRE repatriation remotely.';
                ctaPrimaryHref = `${SITE_URL}/nri-desk`;
                ctaPrimaryLabel = 'Open Global NRI Help Desk';
            } else if (isCorporatePost) {
                ctaHeading = 'Need Corporate Governance, FDI, or RBI/FEMA Secretarial Advisory?';
                ctaBody = 'Connect with our ICSI-registered Practicing Company Secretary wing, Avnish S &amp; Associates, for Indian Subsidiary Setup, FC-GPR/FC-TRS filings, and MCA board governance.';
                ctaPrimaryHref = `${AVNISH_URL}/`;
                ctaPrimaryLabel = 'Visit Avnish S & Associates';
            }

            // Viral Share Links (.com canonical)
            const waConsultHref = `https://wa.me/918126828661?text=${encodeURIComponent('Hello Law Wheels Services LLP, I read your legal article: ' + rawTitle + ' (' + cleanCanonicalUrl + ') and would like a consultation.')}`;
            const waShareHref = `https://wa.me/?text=${encodeURIComponent(rawTitle + ' — ' + cleanCanonicalUrl)}`;
            const liShareHref = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(cleanCanonicalUrl)}`;
            const xShareHref = `https://twitter.com/intent/tweet?text=${encodeURIComponent(rawTitle)}&url=${encodeURIComponent(cleanCanonicalUrl)}`;

            // Auto-extracted FAQs for AEO/GEO Rich Snippets
            const extractedFaqs = extractFaqsFromHtml(parsedContent);

            // Unified Global + Domestic Knowledge Graph Schema
            const graphNodes = [
                {
                    '@type': 'WebSite',
                    '@id': `${SITE_URL}/#website`,
                    'url': `${SITE_URL}/`,
                    'name': 'Law Wheels Services LLP',
                    'inLanguage': 'en',
                    'publisher': { '@id': `${SITE_URL}/#organization` }
                },
                {
                    '@type': ['LegalService', 'Organization'],
                    '@id': `${SITE_URL}/#organization`,
                    'name': 'Law Wheels Services LLP',
                    'legalName': 'Law Wheels Services LLP',
                    'url': `${SITE_URL}/`,
                    'telephone': '+91-8126828661',
                    'email': 'legal@lawwheelsservices.co.in',
                    'logo': {
                        '@type': 'ImageObject',
                        '@id': `${SITE_URL}/#logo`,
                        'url': `${SITE_URL}/lwslogo.png`
                    },
                    'subOrganization': {
                        '@type': 'ProfessionalService',
                        'name': 'Avnish S & Associates',
                        'url': `${AVNISH_URL}/`
                    },
                    'contactPoint': [
                        {
                            '@type': 'ContactPoint',
                            'telephone': '+91-8126828661',
                            'email': 'legal@lawwheelsservices.co.in',
                            'contactType': 'customer service',
                            'areaServed': 'IN',
                            'availableLanguage': ['English', 'Hindi']
                        },
                        {
                            '@type': 'ContactPoint',
                            'telephone': '+91-8126828661',
                            'email': 'legal@lawwheelsservices.co.in',
                            'contactType': 'NRI & International Legal Desk',
                            'areaServed': ['US', 'AE', 'GB', 'CA', 'SG', 'AU', 'IN'],
                            'availableLanguage': ['English', 'Hindi']
                        }
                    ],
                    'areaServed': [
                        { '@type': 'City', 'name': 'Noida' },
                        { '@type': 'City', 'name': 'Greater Noida' },
                        { '@type': 'AdministrativeArea', 'name': 'YEIDA' },
                        { '@type': 'State', 'name': 'Uttar Pradesh' },
                        { '@type': 'Country', 'name': 'India' },
                        { '@type': 'Country', 'name': 'United States' },
                        { '@type': 'Country', 'name': 'United Arab Emirates' },
                        { '@type': 'Country', 'name': 'United Kingdom' },
                        { '@type': 'Country', 'name': 'Canada' },
                        { '@type': 'Country', 'name': 'Singapore' },
                        { '@type': 'Country', 'name': 'Australia' }
                    ]
                },
                {
                    '@type': 'WebPage',
                    '@id': cleanCanonicalUrl,
                    'url': cleanCanonicalUrl,
                    'name': rawTitle,
                    'inLanguage': 'en',
                    'isPartOf': { '@id': `${SITE_URL}/#website` }
                },
                {
                    '@type': 'BlogPosting',
                    '@id': `${cleanCanonicalUrl}#article`,
                    'mainEntityOfPage': { '@id': cleanCanonicalUrl },
                    'headline': rawTitle,
                    'description': plainTextDesc,
                    'image': [imageUrl],
                    'articleSection': rawCategory,
                    'about': rawCategory,
                    'inLanguage': 'en',
                    'isAccessibleForFree': true,
                    'wordCount': wordCount,
                    'datePublished': publishDate,
                    'dateModified': modifiedDate,
                    'speakable': {
                        '@type': 'SpeakableSpecification',
                        'cssSelector': ['.article-h1', '.legal-prose p:first-of-type']
                    },
                    'author': {
                        '@type': 'Person',
                        'name': rawAuthor,
                        'jobTitle': authorJobTitle,
                        'url': authorUrl,
                        'worksFor': { '@id': `${SITE_URL}/#organization` }
                    },
                    'publisher': { '@id': `${SITE_URL}/#organization` }
                },
                {
                    '@type': 'BreadcrumbList',
                    '@id': `${cleanCanonicalUrl}#breadcrumb`,
                    'itemListElement': [
                        { '@type': 'ListItem', 'position': 1, 'name': 'Home', 'item': `${SITE_URL}/` },
                        { '@type': 'ListItem', 'position': 2, 'name': 'Legal Insights', 'item': `${SITE_URL}/blog` },
                        { '@type': 'ListItem', 'position': 3, 'name': rawCategory, 'item': categoryHref },
                        { '@type': 'ListItem', 'position': 4, 'name': rawTitle, 'item': cleanCanonicalUrl }
                    ]
                }
            ];

            if (extractedFaqs.length >= 2) {
                graphNodes.push({
                    '@type': 'FAQPage',
                    '@id': `${cleanCanonicalUrl}#faq`,
                    'mainEntity': extractedFaqs
                });
            }

            const safeSchemaJson = JSON.stringify({ '@context': 'https://schema.org', '@graph': graphNodes }).replace(/</g, '\\u003c');

            htmlTemplate = `<!DOCTYPE html>
<html lang="en">
<head>
    <!-- Google Tag Manager -->
    <script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
    new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
    j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
    'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
    })(window,document,'script','dataLayer','GTM-TH8TN6KN');</script>
    <!-- End Google Tag Manager -->

    <!-- Google Analytics (GA4) -->
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-HMJNY2JD84"></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('js', new Date());
      gtag('config', 'G-HMJNY2JD84');
    </script>

    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${fullTitle}</title>
    <meta name="description" content="${safeDesc}">
    <meta name="author" content="${safeAuthor}">
    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
    <link rel="canonical" href="${cleanCanonicalUrl}">
    <link rel="alternate" hreflang="en" href="${cleanCanonicalUrl}">
    <link rel="alternate" hreflang="x-default" href="${cleanCanonicalUrl}">

    <!-- Favicons -->
    <link rel="apple-touch-icon" sizes="180x180" href="${SITE_URL}/apple-touch-icon.png">
    <link rel="icon" type="image/png" sizes="32x32" href="${SITE_URL}/favicon-32x32.png">
    <link rel="icon" type="image/png" sizes="16x16" href="${SITE_URL}/favicon-16x16.png">
    <link rel="icon" type="image/x-icon" href="${SITE_URL}/favicon.ico">

    <!-- Open Graph, Global Multi-Region & Article Freshness Meta -->
    <meta property="og:locale" content="en_IN">
    <meta property="og:locale:alternate" content="en_US">
    <meta property="og:locale:alternate" content="en_GB">
    <meta property="og:locale:alternate" content="en_CA">
    <meta property="og:locale:alternate" content="en_SG">
    <meta property="og:locale:alternate" content="en_AE">
    <meta property="og:locale:alternate" content="en_AU">
    <meta property="og:title" content="${fullTitle}">
    <meta property="og:description" content="${safeDesc}">
    <meta property="og:image" content="${safeImageUrl}">
    <meta property="og:url" content="${cleanCanonicalUrl}">
    <meta property="og:type" content="article">
    <meta property="og:site_name" content="Law Wheels Services LLP">
    <meta property="article:published_time" content="${publishDate}">
    <meta property="article:modified_time" content="${modifiedDate}">
    <meta property="article:section" content="${safeCategory}">
    <meta property="article:author" content="${safeAuthor}">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${fullTitle}">
    <meta name="twitter:description" content="${safeDesc}">
    <meta name="twitter:image" content="${safeImageUrl}">

    <script type="application/ld+json">${safeSchemaJson}</script>

    <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css" rel="stylesheet">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=Montserrat:wght@600;700;800&family=Playfair+Display:ital,wght@0,500;0,600;0,700;1,500&display=swap" rel="stylesheet">

    <style>
        :root {
            --lws-navy: #0B132B;
            --lws-navy-dark: #060B19;
            --lws-gold: #C5A059;
            --lws-gold-light: #DFC07D;
            --lws-ivory: #F8F9FA;
            --lws-cream: #F4F1EA;
            --lws-ink: #111827;
            --lws-slate: #4B5563;
            --lws-border: rgba(11, 19, 43, 0.1);
        }
        *, *::before, *::after { box-sizing: border-box; }
        html { scroll-behavior: smooth; overflow-x: hidden; }
        body { margin: 0; padding: 0; background-color: var(--lws-ivory); color: var(--lws-ink); font-family: 'Inter', system-ui, sans-serif; line-height: 1.7; overflow-x: hidden; }
        h1, h2, h3, .font-serif { font-family: 'Playfair Display', Georgia, serif; }

        /* Institutional Header */
        .lws-header { position: sticky; top: 0; z-index: 1030; background: var(--lws-navy); box-shadow: 0 4px 20px rgba(6, 11, 25, 0.18); }
        .lws-container { max-width: 1360px; margin: 0 auto; padding: 0 20px; }
        .lws-nav-inner { display: flex; justify-content: space-between; align-items: center; height: 72px; gap: 14px; }
        .lws-brand { display: flex; align-items: center; gap: 11px; text-decoration: none; flex-shrink: 0; }
        .lws-brand img { width: 38px; height: 38px; border-radius: 6px; background: #fff; padding: 3px; object-fit: contain; }
        .lws-brand-text { display: flex; flex-direction: column; }
        .lws-brand-name { font-family: 'Montserrat', sans-serif; color: #fff; font-weight: 800; font-size: clamp(0.78rem, 3.4vw, 1rem); letter-spacing: 0.35px; line-height: 1.15; white-space: nowrap; }
        .lws-brand-sub { color: var(--lws-gold-light); font-size: clamp(0.55rem, 2vw, 0.65rem); letter-spacing: 0.7px; text-transform: uppercase; font-weight: 600; white-space: nowrap; }
        .lws-nav-links { display: flex; align-items: center; gap: 6px; list-style: none; margin: 0; padding: 0; }
        .lws-nav-links a { color: #E2E8F0; text-decoration: none; font-size: 0.84rem; font-weight: 500; padding: 7px 10px; border-radius: 5px; white-space: nowrap; }
        .lws-nav-links a:hover, .lws-nav-links a.active { color: var(--lws-gold-light); background: rgba(255,255,255,0.08); }
        .btn-nav-solid { background: var(--lws-gold); color: var(--lws-navy-dark); text-decoration: none; padding: 8px 14px; border-radius: 5px; font-size: 0.8rem; font-weight: 700; white-space: nowrap; }
        .btn-nav-solid:hover { background: var(--lws-gold-light); color: var(--lws-navy-dark); }
        @media (max-width: 1024px) { .lws-nav-links { display: none; } }

        /* Article Banner */
        .article-banner { background: var(--lws-navy); color: #fff; padding: 48px 20px 56px; border-bottom: 3px solid var(--lws-gold); }
        .article-banner-inner { max-width: 960px; margin: 0 auto; }
        .lws-breadcrumb { display: flex; flex-wrap: wrap; gap: 8px; font-size: 0.8rem; color: #94A3B8; margin-bottom: 18px; }
        .lws-breadcrumb a { color: var(--lws-gold-light); text-decoration: none; }
        .article-cat-pill { display: inline-block; background: rgba(197, 160, 89, 0.16); border: 1px solid rgba(197, 160, 89, 0.45); color: var(--lws-gold-light); font-family: 'Montserrat', sans-serif; font-size: 0.7rem; font-weight: 700; letter-spacing: 1.2px; text-transform: uppercase; padding: 4px 12px; border-radius: 4px; margin-bottom: 14px; text-decoration: none; }
        .article-cat-pill:hover { background: var(--lws-gold); color: var(--lws-navy-dark); }
        .article-h1 { font-family: 'Playfair Display', serif; font-size: clamp(1.9rem, 3.8vw, 2.9rem); font-weight: 700; line-height: 1.2; color: #fff; margin-bottom: 18px; }
        .article-meta-row { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px; }
        .article-meta { display: flex; flex-wrap: wrap; gap: 18px; font-size: 0.86rem; color: #CBD5E1; }
        .article-meta i { color: var(--lws-gold); margin-right: 6px; }
        .article-meta a { color: #fff; text-decoration: underline; text-decoration-color: rgba(197, 160, 89, 0.6); }

        /* Viral Share Strip */
        .share-bar { display: inline-flex; align-items: center; gap: 8px; }
        .share-btn { width: 34px; height: 34px; border-radius: 5px; border: 1px solid rgba(197, 160, 89, 0.4); background: rgba(255,255,255,0.06); color: var(--lws-gold-light); display: inline-flex; align-items: center; justify-content: center; text-decoration: none; font-size: 0.86rem; cursor: pointer; transition: all 0.2s; }
        .share-btn:hover { background: var(--lws-gold); color: var(--lws-navy-dark); border-color: var(--lws-gold); }
        .share-btn-light { border-color: rgba(11,19,43,0.18); background: var(--lws-ivory); color: var(--lws-navy); }
        .share-btn-light:hover { background: var(--lws-navy); color: var(--lws-gold-light); border-color: var(--lws-navy); }

        /* Article Paper */
        .article-wrap { max-width: 960px; margin: 0 auto; padding: 44px 20px 80px; }
        .article-sheet { background: #fff; border: 1px solid rgba(11, 19, 43, 0.1); border-top: 4px solid var(--lws-navy); border-radius: 6px; overflow: hidden; box-shadow: 0 12px 30px rgba(11, 19, 43, 0.04); }
        .article-hero-img { width: 100%; max-height: 460px; object-fit: cover; display: block; border-bottom: 1px solid var(--lws-border); }
        .article-pad { padding: 40px 44px; }
        .legal-prose { font-size: 1.04rem; line-height: 1.85; color: #1F2937; word-wrap: break-word; overflow-x: auto; }
        .legal-prose h2, .legal-prose h3, .legal-prose h4 { font-family: 'Playfair Display', serif; color: var(--lws-navy); margin-top: 2rem; margin-bottom: 0.9rem; font-weight: 700; }
        .legal-prose h2 { font-size: 1.65rem; border-bottom: 1px solid var(--lws-border); padding-bottom: 8px; }
        .legal-prose h3 { font-size: 1.35rem; }
        .legal-prose p { margin-bottom: 1.3rem; }
        .legal-prose ul, .legal-prose ol { margin-bottom: 1.4rem; padding-left: 1.4rem; }
        .legal-prose li { margin-bottom: 0.55rem; }
        .legal-prose blockquote { background: var(--lws-cream); border-left: 4px solid var(--lws-gold); padding: 18px 22px; margin: 1.6rem 0; font-style: italic; color: var(--lws-navy); border-radius: 0 6px 6px 0; }
        .legal-prose img { max-width: 100%; height: auto; border-radius: 6px; }
        .legal-prose a { color: #1E3A8A; font-weight: 600; }
        .legal-prose table { width: 100%; border-collapse: collapse; margin: 1.7rem 0; font-size: 0.94rem; line-height: 1.6; }
        .legal-prose th, .legal-prose td { border: 1px solid rgba(11, 19, 43, 0.16); padding: 11px 14px; text-align: left; vertical-align: top; }
        .legal-prose th { background: var(--lws-navy); color: #fff; font-weight: 600; }
        .legal-prose tbody tr:nth-child(even) { background: #F8FAFC; }

        .cta-band { margin-top: 34px; background: var(--lws-navy); color: #fff; border-left: 4px solid var(--lws-gold); border-radius: 6px; padding: 28px 30px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 18px; }
        .cta-band h3 { font-family: 'Playfair Display', serif; font-size: 1.35rem; margin: 0 0 6px; color: #fff; }
        .cta-band p { margin: 0; font-size: 0.9rem; color: #CBD5E1; max-width: 560px; }

        .article-disclaimer { margin-top: 24px; padding: 16px 20px; background: var(--lws-ivory); border-left: 3px solid var(--lws-navy); font-size: 0.82rem; color: var(--lws-slate); line-height: 1.6; }
        .back-row { margin-top: 26px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; }
        .btn-back-blog { display: inline-flex; align-items: center; gap: 8px; background: var(--lws-navy); color: var(--lws-gold-light); text-decoration: none; padding: 10px 22px; border-radius: 5px; font-family: 'Montserrat', sans-serif; font-size: 0.78rem; font-weight: 700; letter-spacing: 0.8px; text-transform: uppercase; }
        .btn-back-blog:hover { background: var(--lws-gold); color: var(--lws-navy-dark); }

        /* Footer */
        .lws-footer { background: #050914; color: #CBD5E1; border-top: 1px solid rgba(197, 160, 89, 0.2); padding: 48px 20px 26px; font-size: 0.88rem; }
        .lws-footer a { color: #94A3B8; text-decoration: none; }
        .lws-footer a:hover { color: #fff; }
        @media (max-width: 768px) {
            .article-pad { padding: 24px 20px; }
            .article-wrap { padding: 28px 14px 60px; }
            .legal-prose table { display: block; overflow-x: auto; }
        }
    </style>
</head>
<body>
    <noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-TH8TN6KN" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>

    <header class="lws-header">
        <div class="lws-container lws-nav-inner">
            <a href="${SITE_URL}/" class="lws-brand">
                <img src="${SITE_URL}/lwslogo.png" alt="Law Wheels Services LLP Logo" width="38" height="38">
                <div class="lws-brand-text">
                    <span class="lws-brand-name">LAW WHEELS SERVICES LLP</span>
                    <span class="lws-brand-sub">Corporate Real Estate Consultants</span>
                </div>
            </a>
            <nav aria-label="Primary Navigation">
                <ul class="lws-nav-links">
                    <li><a href="${SITE_URL}/about">About</a></li>
                    <li><a href="${SITE_URL}/services">Services</a></li>
                    <li><a href="${SITE_URL}/nri-desk" style="color:var(--lws-gold-light);font-weight:600;">NRI Desk</a></li>
                    <li><a href="${SITE_URL}/blog" class="active">Blog</a></li>
                    <li><a href="${SITE_URL}/calculator">Calculator</a></li>
                    <li><a href="${SITE_URL}/testimonials">Reviews</a></li>
                </ul>
            </nav>
            <a href="${SITE_URL}/contact" class="btn-nav-solid">Contact Us</a>
        </div>
    </header>

    <section class="article-banner">
        <div class="article-banner-inner">
            <nav class="lws-breadcrumb" aria-label="Breadcrumb">
                <a href="${SITE_URL}/">Home</a>
                <span>/</span>
                <a href="${SITE_URL}/blog">Legal Insights</a>
                <span>/</span>
                <a href="${escapeHtml(categoryHref)}">${safeCategory}</a>
            </nav>
            <a href="${escapeHtml(categoryHref)}" class="article-cat-pill">${safeCategory}</a>
            <h1 class="article-h1">${safeTitle}</h1>
            <div class="article-meta-row">
                <div class="article-meta">
                    <span><i class="fas fa-user-tie"></i> <a href="${escapeHtml(authorUrl)}" rel="author"><strong>${safeAuthor}</strong></a></span>
                    <span><i class="far fa-calendar-alt"></i> <time datetime="${publishDate}">${escapeHtml(displayDate)}</time></span>
                    <span><i class="far fa-clock"></i> ${readTimeMins} min read</span>
                </div>
                <div class="share-bar" aria-label="Share this briefing">
                    <a href="${escapeHtml(waShareHref)}" target="_blank" rel="noopener noreferrer" class="share-btn" title="Share on WhatsApp" aria-label="Share on WhatsApp"><i class="fab fa-whatsapp"></i></a>
                    <a href="${escapeHtml(liShareHref)}" target="_blank" rel="noopener noreferrer" class="share-btn" title="Share on LinkedIn" aria-label="Share on LinkedIn"><i class="fab fa-linkedin-in"></i></a>
                    <a href="${escapeHtml(xShareHref)}" target="_blank" rel="noopener noreferrer" class="share-btn" title="Share on X" aria-label="Share on X"><i class="fab fa-x-twitter"></i></a>
                    <button type="button" class="share-btn" onclick="copyArticleUrl(this)" title="Copy article link" aria-label="Copy link"><i class="fas fa-link"></i></button>
                </div>
            </div>
        </div>
    </section>

    <main class="article-wrap">
        <article class="article-sheet">
            ${post.imageUrl ? `<img src="${safeImageUrl}" class="article-hero-img" alt="${safeImageAlt}" loading="eager">` : ''}
            <div class="article-pad">
                <div class="legal-prose">
                    ${parsedContent}
                </div>

                <div class="cta-band">
                    <div>
                        <h3>${ctaHeading}</h3>
                        <p>${ctaBody}</p>
                    </div>
                    <a href="${escapeHtml(ctaPrimaryHref)}" class="btn-nav-solid" style="padding:11px 20px;">${ctaPrimaryLabel}</a>
                </div>

                <div class="article-disclaimer">
                    <strong>Legal Note:</strong> This briefing is published by Law Wheels Services LLP strictly for general statutory awareness and does not constitute formal legal advice or establish an attorney-client relationship. Applicable statutes, authority circulars, and tax provisions are subject to periodic amendment.
                </div>

                <div class="back-row">
                    <a href="${SITE_URL}/blog" class="btn-back-blog"><i class="fas fa-arrow-left"></i> All Publications</a>
                    <div class="d-flex align-items-center gap-2 flex-wrap">
                        <div class="share-bar" aria-label="Share article">
                            <a href="${escapeHtml(waShareHref)}" target="_blank" rel="noopener noreferrer" class="share-btn share-btn-light" title="Share on WhatsApp"><i class="fab fa-whatsapp"></i></a>
                            <a href="${escapeHtml(liShareHref)}" target="_blank" rel="noopener noreferrer" class="share-btn share-btn-light" title="Share on LinkedIn"><i class="fab fa-linkedin-in"></i></a>
                            <button type="button" class="share-btn share-btn-light" onclick="copyArticleUrl(this)" title="Copy clean .com URL"><i class="fas fa-link"></i></button>
                        </div>
                        <a href="${escapeHtml(waConsultHref)}" target="_blank" rel="noopener noreferrer" class="btn-nav-solid" style="background:#16A34A;color:#fff;padding:10px 18px;"><i class="fab fa-whatsapp me-1"></i> Consult on WhatsApp</a>
                    </div>
                </div>
            </div>
        </article>
    </main>

    <footer class="lws-footer">
        <div class="lws-container text-center">
            <p class="mb-2 text-white fw-bold" style="font-family:'Montserrat',sans-serif;letter-spacing:0.6px;">LAW WHEELS SERVICES LLP — Corporate Real Estate Consultants</p>
            <p class="mb-2 small">Head Office: Office No. T-93F, 2nd Floor, Galaxy Blue Sapphire Plaza, Sector-4, Greater Noida West – 201308 &nbsp;|&nbsp; Noida Chamber: Chamber No. 72, Sub-Registrar Office, Sector-33, Noida – 201301</p>
            <p class="mb-2 small"><a href="tel:+918126828661">+91 8126828661</a> &nbsp;|&nbsp; <a href="mailto:legal@lawwheelsservices.co.in">legal@lawwheelsservices.co.in</a> &nbsp;|&nbsp; <a href="${SITE_URL}/nri-desk">Global NRI Help Desk</a> &nbsp;|&nbsp; <a href="${SITE_URL}/services">Practice Areas</a> &nbsp;|&nbsp; <a href="${AVNISH_URL}/">Avnish S &amp; Associates (CS Wing)</a></p>
            <p class="mb-0 small" style="color:#64748B;">&copy; 2026 LAW WHEELS SERVICES LLP. All Rights Reserved.</p>
        </div>
    </footer>

    <script>
        function copyArticleUrl(btn) {
            var url = '${cleanCanonicalUrl}';
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(url).then(function() {
                    btn.innerHTML = '<i class="fas fa-check"></i>';
                    setTimeout(function() { btn.innerHTML = '<i class="fas fa-link"></i>'; }, 1800);
                }).catch(function() {});
            }
        }
    </script>
</body>
</html>`;

            cache.set(cacheKey, htmlTemplate);
        }

        // Enterprise HTTP Canonical Header (protects against direct Render URL indexing)
        res.set('Link', `<${cleanCanonicalUrl}>; rel="canonical"`);
        res.set('Content-Type', 'text/html; charset=utf-8');
        res.send(htmlTemplate);
    } catch (err) {
        console.error('SSR Blog Error:', err);
        res.status(500).send('<h1 style="text-align:center;font-family:sans-serif;margin-top:50px;">Server Error generating publication.</h1>');
    }
});

// Backward compatibility redirect for old share links
app.get('/share/:slug', (req, res) => {
    res.redirect(301, `${SITE_URL}/blog/${encodeURIComponent(req.params.slug)}`);
});

// ==========================================
// 7. BLOG API ROUTES (CUSTOM SLUGS + EDIT SUPPORT)
// ==========================================
app.get('/posts', apiLimiter, async (req, res) => {
    try {
        const cacheKey = 'all_posts';
        let posts = cache.get(cacheKey);
        if (!posts) {
            posts = await Post.find().sort({ createdAt: -1 });
            cache.set(cacheKey, posts);
        }
        res.json(posts);
    } catch (err) {
        res.status(500).json({ error: 'Server Error', details: err.message });
    }
});

app.get('/posts/category/:name', apiLimiter, async (req, res) => {
    try {
        const categoryName = decodeURIComponent(req.params.name).replace(/-/g, ' ');
        const cacheKey = `posts_cat_${categoryName}`;
        let posts = cache.get(cacheKey);

        if (!posts) {
            posts = await Post.find({
                category: { $regex: new RegExp(`^${escapeRegex(categoryName)}$`, 'i') }
            }).sort({ createdAt: -1 });
            cache.set(cacheKey, posts);
        }
        res.json(posts);
    } catch (err) {
        res.status(500).json({ error: 'Server Error', details: err.message });
    }
});

app.get('/posts/:slug', apiLimiter, async (req, res) => {
    try {
        const cacheKey = `post_${req.params.slug}`;
        let processedPost = cache.get(cacheKey);

        if (!processedPost) {
            const post = await Post.findOne({ slug: req.params.slug });
            if (post) {
                const parsedHtml = renderPostContent(post.content);
                let aiSummary = (post.seoDescription && String(post.seoDescription).trim())
                    || stripHtml(parsedHtml).substring(0, 160).trim();
                if (!post.seoDescription && aiSummary.length >= 160) aiSummary += '...';

                processedPost = {
                    ...post.toObject(),
                    content: parsedHtml,
                    seoSummary: aiSummary
                };
                cache.set(cacheKey, processedPost);
            } else {
                return res.status(404).json({ error: 'Post not found' });
            }
        }
        res.json(processedPost);
    } catch (err) {
        res.status(500).json({ error: 'Server Error', details: err.message });
    }
});

app.post('/add-post', formLimiter, upload.single('image'), async (req, res) => {
    try {
        const slugSeed = (req.body.customSlug && String(req.body.customSlug).trim()) || req.body.title;
        const postSlug = await generateUniqueSlug(slugSeed, Post, 'legal-insight');
        const newPost = new Post({
            title: req.body.title,
            slug: postSlug,
            content: req.body.content,
            author: req.body.author,
            category: req.body.category,
            seoDescription: req.body.seoDescription || '',
            imageAlt: req.body.imageAlt || '',
            imageUrl: req.file ? req.file.path : null
        });
        const savedPost = await newPost.save();
        cache.flushAll();
        res.json(savedPost);
    } catch (err) {
        if (err.code === 11000) return res.status(409).json({ message: 'Title or slug already exists.' });
        res.status(400).json({ error: 'Error saving post', details: err.message });
    }
});

// Preserves existing slug on edit so already-indexed Google URLs never break into 404s
app.put('/posts/:id', formLimiter, upload.single('image'), async (req, res) => {
    try {
        const updateData = {
            title: req.body.title,
            content: req.body.content,
            author: req.body.author,
            category: req.body.category,
            seoDescription: req.body.seoDescription || '',
            imageAlt: req.body.imageAlt || ''
        };
        if (req.file) {
            updateData.imageUrl = req.file.path;
        }
        const updatedPost = await Post.findByIdAndUpdate(
            req.params.id,
            updateData,
            { new: true, runValidators: true }
        );
        if (!updatedPost) return res.status(404).json({ error: 'Post not found' });
        cache.flushAll();
        res.json(updatedPost);
    } catch (err) {
        res.status(400).json({ error: 'Error updating post', details: err.message });
    }
});

app.delete('/posts/:id', formLimiter, async (req, res) => {
    try {
        await Post.findByIdAndDelete(req.params.id);
        cache.flushAll();
        res.json({ message: 'Post deleted successfully.' });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// ==========================================
// 8. FEEDBACK / TESTIMONIAL ROUTES (100% COMPATIBLE)
// ==========================================
app.post('/add-feedback', formLimiter, async (req, res) => {
    try {
        const newFeedback = new Feedback({
            clientName: req.body.clientName,
            address: req.body.address,
            occupation: req.body.occupation,
            serviceTaken: req.body.serviceTaken,
            feedbackContent: req.body.feedbackContent,
            isApproved: false
        });
        await newFeedback.save();
        cache.flushAll();
        res.status(201).json({ message: 'Feedback submitted.' });
    } catch (err) {
        res.status(400).json({ error: 'Failed to submit.', details: err.message });
    }
});

app.get('/testimonials', apiLimiter, async (req, res) => {
    try {
        const cacheKey = 'approved_testimonials';
        let testimonials = cache.get(cacheKey);
        if (!testimonials) {
            testimonials = await Feedback.find({ isApproved: true }).sort({ createdAt: -1 });
            cache.set(cacheKey, testimonials);
        }
        res.json(testimonials);
    } catch (err) {
        res.status(500).json({ error: 'Error fetching testimonials.' });
    }
});

app.get('/feedback/pending', apiLimiter, async (req, res) => {
    try {
        const pending = await Feedback.find({ isApproved: false }).sort({ createdAt: -1 });
        res.json(pending);
    } catch (err) {
        res.status(500).json({ error: 'Error fetching pending feedback.' });
    }
});

app.put('/feedback/approve/:id', formLimiter, async (req, res) => {
    try {
        await Feedback.findByIdAndUpdate(req.params.id, { isApproved: true }, { new: true });
        cache.flushAll();
        res.json({ message: 'Feedback approved.' });
    } catch (err) {
        res.status(400).json({ error: 'Error approving feedback.' });
    }
});

app.delete('/feedback/:id', formLimiter, async (req, res) => {
    try {
        await Feedback.findByIdAndDelete(req.params.id);
        cache.flushAll();
        res.json({ message: 'Feedback deleted.' });
    } catch (err) {
        res.status(400).json({ error: 'Error deleting feedback.' });
    }
});

// ==========================================
// 9. CAREERS / JOB PORTAL ROUTES (CLEAN SLUGS + EDIT SUPPORT)
// ==========================================
app.get('/jobs', apiLimiter, async (req, res) => {
    try {
        const cacheKey = 'active_jobs';
        let jobs = cache.get(cacheKey);
        if (!jobs) {
            jobs = await Job.find({ isActive: true }).sort({ createdAt: -1 });
            cache.set(cacheKey, jobs);
        }
        res.json(jobs);
    } catch (err) {
        res.status(500).json({ error: 'Error fetching jobs' });
    }
});

app.get('/jobs/:slug', apiLimiter, async (req, res) => {
    try {
        const cacheKey = `job_${req.params.slug}`;
        let jobObj = cache.get(cacheKey);
        if (!jobObj) {
            const job = await Job.findOne({ slug: req.params.slug, isActive: true });
            if (job) {
                jobObj = { ...job.toObject(), description: renderPostContent(job.description) };
                cache.set(cacheKey, jobObj);
            } else {
                return res.status(404).json({ error: 'Job not found.' });
            }
        }
        res.json(jobObj);
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.get('/admin/jobs', apiLimiter, async (req, res) => {
    try {
        const jobs = await Job.find().sort({ createdAt: -1 });
        res.json(jobs);
    } catch (err) {
        res.status(500).json({ error: 'Error fetching jobs' });
    }
});

app.post('/add-job', formLimiter, async (req, res) => {
    try {
        const jobSlug = await generateUniqueSlug(req.body.title, Job, 'legal-vacancy');
        const newJob = new Job({ ...req.body, slug: jobSlug, isActive: true });
        const savedJob = await newJob.save();
        cache.flushAll();
        res.status(201).json(savedJob);
    } catch (err) {
        res.status(400).json({ error: 'Error saving job post.', details: err.message });
    }
});

// Preserves existing slug on edit
app.put('/jobs/:id', formLimiter, async (req, res) => {
    try {
        const { slug, _id, ...updateData } = req.body;
        const updatedJob = await Job.findByIdAndUpdate(
            req.params.id,
            updateData,
            { new: true, runValidators: true }
        );
        if (!updatedJob) return res.status(404).json({ error: 'Job not found' });
        cache.flushAll();
        res.json(updatedJob);
    } catch (err) {
        res.status(400).json({ error: 'Error updating job post.', details: err.message });
    }
});

app.put('/jobs/toggle/:id', formLimiter, async (req, res) => {
    try {
        const job = await Job.findById(req.params.id);
        if (!job) return res.status(404).json({ error: 'Job not found' });
        job.isActive = !job.isActive;
        await job.save();
        cache.flushAll();
        res.json({ message: `Job is now ${job.isActive ? 'Active' : 'Closed'}` });
    } catch (err) {
        res.status(400).json({ error: 'Error updating job status.' });
    }
});

app.delete('/jobs/:id', formLimiter, async (req, res) => {
    try {
        await Job.findByIdAndDelete(req.params.id);
        cache.flushAll();
        res.json({ message: 'Job deleted successfully.' });
    } catch (err) {
        res.status(400).json({ error: 'Could not delete job.' });
    }
});

app.use((req, res) => {
    res.status(404).json({ error: 'LWS API Route not found.' });
});