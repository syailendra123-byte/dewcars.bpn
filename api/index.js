const fs = require('fs');
const path = require('path');
const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwAFCz39BZ5quPI1j65e6VSjDume9ppJkNliFqE-TYpgtv9yRifcbVctbo36IpncPs/exec";
const WA_NUMBER = "628980008204";
const MANIFEST_PATH = path.join(process.cwd(), 'assets', 'manifest.json');

function normalizeName(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function encodePath(value) {
    return String(value).split('/').map(segment => encodeURIComponent(segment)).join('/');
}

function loadCarManifest() {
    try {
        const parsed = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
        return Array.isArray(parsed.cars) ? parsed.cars : [];
    } catch (err) {
        console.error('Gagal membaca assets/manifest.json:', err.message);
        return [];
    }
}

const CARS_MANIFEST = loadCarManifest();
const MANIFEST_BY_NAME = new Map(
    CARS_MANIFEST.map(car => [normalizeName(car.name), car])
);

function assetUrl(folder, file) {
    return `assets/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
}

function resolveCarImages(car) {
    const rawImages = String(car["Nama gambar mobil"] || '')
        .split('&&')
        .map(img => img.trim())
        .filter(Boolean);

    const isExplicitPath = rawImages.length > 0 && rawImages.every(img =>
        /^(https?:\/\/|\/|\.\/|assets\/)/i.test(img)
    );
    if (isExplicitPath) {
        return rawImages.map(img => /^https?:\/\//i.test(img) ? img : encodePath(img));
    }

    const carName = String(car["Nama Mobil"] || '').trim();
    const entry = MANIFEST_BY_NAME.get(normalizeName(carName));
    if (entry && Array.isArray(entry.images) && entry.images.length > 0) {
        return entry.images.map(file => assetUrl(entry.folder, file));
    }

    return rawImages.map((_, index) => assetUrl(carName, `${carName} ${index + 1}.jpeg`));
}

let memoryCache = { data: null, timestamp: 0 };
const MEMORY_CACHE_TTL = 5 * 60 * 1000; 
const FETCH_TIMEOUT_MS = 8000; 

async function fetchWithRetry(url, attempts = 2) {
    for (let i = 0; i < attempts; i++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        try {
            const response = await fetch(url, { signal: controller.signal });
            clearTimeout(timer);
            if (!response.ok) throw new Error("Status bukan 200: " + response.status);
            return await response.json();
        } catch (err) {
            clearTimeout(timer);
            console.error(`Percobaan fetch ke-${i + 1} gagal:`, err.message);
            if (i === attempts - 1) throw err; 
        }
    }
}

function formatPrice(rawPrice) {
    const num = Number(rawPrice);
    return (!isNaN(num) && rawPrice !== "") ? `Rp ${num.toLocaleString('id-ID')}` : rawPrice;
}

function parseReasons(rawText) {
    if (!rawText) return '';
    const pattern = /\s*\$\{([^}]+)\}/g;
    const baseText = rawText.split('${')[0].trim();
    let html = baseText ? `<div class="reason-line">${escapeHtml(baseText)}</div>` : "";
    let match;
    pattern.lastIndex = 0;
    while ((match = pattern.exec(rawText)) !== null) {
        html += `<div class="reason-line">${escapeHtml(match[1].trim())}</div>`;
    }
    return html;
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function renderCarCard(car) {
    const rawStatus = String(car["Status"] || "").trim();
    const statusKey = rawStatus.toLowerCase();
    const isAvailable = statusKey === "tersedia";
    const isReserved = statusKey === "booked";
    const badgeClass = isAvailable ? "badge-available" : (isReserved ? "badge-reserved" : "badge-sold");
    const badgeText = isAvailable ? "Tersedia" : (isReserved ? "Booked" : (rawStatus || "Terjual"));
    const formattedPrice = formatPrice(car["Harga"]);
    const reasonsHTML = parseReasons(car["Alasan harus dibeli"]);

    const imageArray = resolveCarImages(car);
    const coverImage = imageArray[0] || "placeholder.jpg";

    const galleryButtons = imageArray.length > 1
        ? `<button class="carousel-btn left">←</button><button class="carousel-btn right">→</button>`
        : '';

    const carName = escapeHtml(car["Nama Mobil"] || "Mobil");
    const waMessage = encodeURIComponent(`Halo kak, saya ingin menanyakan tentang ${carName}?`);
    const waLink = `https://wa.me/${WA_NUMBER}?text=${waMessage}`;

    return `
        <div class="luxury-card">
            <div class="car-image-container">
                <img src="${coverImage}" alt="${carName}" class="car-img carousel-img-transition" data-images="${imageArray.join('&&')}" data-index="0">
                ${galleryButtons}
            </div>
            <div>
                <div class="card-header">
                    <h2 class="car-name">${carName}</h2>
                    <span class="badge ${badgeClass}">${escapeHtml(badgeText)}</span>
                </div>
                <div class="car-color">Warna: ${escapeHtml(car["Warna Mobil"] || '—')}</div>
                <p class="car-description">"${escapeHtml(car["Kata kata untuk mobil"] || '')}"</p>
                <div class="car-reasons">${reasonsHTML}</div>
            </div>
            <div class="car-price">${formattedPrice}</div>
            <div class="focus-wa-container">
                <a href="${waLink}" class="focus-wa-btn track-wa-focus" target="_blank">Tanya di WhatsApp</a>
            </div>
        </div>
    `;
}

async function getCarsData() {
    const now = Date.now();
    if (memoryCache.data && (now - memoryCache.timestamp) < MEMORY_CACHE_TTL) {
        return memoryCache.data;
    }

    try {
        const data = await fetchWithRetry(APPS_SCRIPT_URL);
        memoryCache = { data, timestamp: now };
        return data;
    } catch (err) {
        if (memoryCache.data) {
            console.error("Fetch baru gagal, pakai data cache lama sebagai cadangan:", err.message);
            return memoryCache.data;
        }
        
        throw err;
    }
}

module.exports = async (req, res) => {
    try {
        const cars = await getCarsData();
        const cardsHTML = cars.map(renderCarCard).join('');
        
        const templatePath = path.join(process.cwd(), 'template.html');
        let html = fs.readFileSync(templatePath, 'utf-8');
        
        html = html.replace(
            '<div id="car-showcase-grid" class="car-grid" style="display: none;"></div>',
            `<div id="car-showcase-grid" class="car-grid grid-loaded" style="display: grid;">${cardsHTML}</div>`
        );
        
        html = html.replace(
            '<div id="loading-element" class="loading-status">',
            '<div id="loading-element" class="loading-status" style="display: none;">'
        );
        
        res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=86400');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.status(200).send(html);
    } catch (error) {
        console.error("SSR render error:", error);
                
        const templatePath = path.join(process.cwd(), 'template.html');
        const html = fs.readFileSync(templatePath, 'utf-8');
        res.status(200).send(html);
    }
};