// functions/index.js
// Cloudflare Pages Function untuk route "/": merender katalog mobil di server
// supaya crawler menerima HTML yang sudah berisi data.

const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwAFCz39BZ5quPI1j65e6VSjDume9ppJkNliFqE-TYpgtv9yRifcbVctbo36IpncPs/exec";
const WA_NUMBER = "628980008204";

const FRESH_MS = 5 * 60 * 1000;      // umur data yang masih dianggap segar
const STALE_SECONDS = 24 * 60 * 60;  // lama data cadangan disimpan di cache
const FETCH_TIMEOUT_MS = 6000;       // batas tunggu per percobaan ke Apps Script

function normalizeName(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function encodePath(value) {
    return String(value).split('/').map(segment => encodeURIComponent(segment)).join('/');
}

function assetUrl(folder, file) {
    return `assets/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
}

// Tentukan daftar URL gambar untuk satu mobil:
// 1) override manual dari kolom Spreadsheet (kalau sudah berupa path/URL)
// 2) manifest berdasarkan "Nama Mobil"
// 3) fallback pola assets/<Nama Mobil>/<Nama Mobil> N.jpeg
function resolveCarImages(car, manifestByName) {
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
    const entry = manifestByName.get(normalizeName(carName));
    if (entry && Array.isArray(entry.images) && entry.images.length > 0) {
        return entry.images.map(file => assetUrl(entry.folder, file));
    }

    return rawImages.map((_, index) => assetUrl(carName, `${carName} ${index + 1}.jpeg`));
}

// Format angka harga jadi format Rupiah, contoh: 150000000 -> "Rp 150.000.000"
function formatPrice(rawPrice) {
    const num = Number(rawPrice);
    return (!isNaN(num) && rawPrice !== "") ? `Rp ${num.toLocaleString('id-ID')}` : rawPrice;
}

// Pecah teks "Alasan harus dibeli" (format "teks ${teks2} ${teks3}") jadi baris-baris terpisah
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

// Escape karakter HTML berbahaya dari data Sheet, supaya aman disuntik ke halaman
// (mencegah data iseng di Sheet merusak tampilan atau jadi celah XSS)
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// Render satu kartu mobil jadi string HTML.
// PENTING: struktur & class-name harus PERSIS sama dengan yang dibuat
// renderCarCards() di script.js, supaya fitur carousel & focus-mode di
// browser tetap jalan normal walau kartunya sudah dirender duluan di server.
function renderCarCard(car, manifestByName) {
    const rawStatus = String(car["Status"] || "").trim();
    const statusKey = rawStatus.toLowerCase();
    const isAvailable = statusKey === "tersedia";
    const isReserved = statusKey === "booked";
    const badgeClass = isAvailable ? "badge-available" : (isReserved ? "badge-reserved" : "badge-sold");
    const badgeText = isAvailable ? "Tersedia" : (isReserved ? "Booked" : (rawStatus || "Terjual"));
    const formattedPrice = formatPrice(car["Harga"]);
    const reasonsHTML = parseReasons(car["Alasan harus dibeli"]);

    const imageArray = resolveCarImages(car, manifestByName);
    const coverImage = imageArray[0] || "placeholder.jpg";

    const galleryButtons = imageArray.length > 1
        ? `<button class="carousel-btn left">←</button><button class="carousel-btn right">→</button>`
        : '';

    const rawName = car["Nama Mobil"] || "Mobil";
    const carName = escapeHtml(rawName); // khusus untuk disisipkan ke HTML
    const waMessage = encodeURIComponent(`Halo kak, saya ingin menanyakan tentang ${rawName}?`);
    const waLink = `https://wa.me/${WA_NUMBER}?text=${waMessage}`;

    return `
        <div class="luxury-card">
            <div class="car-image-container">
                <img src="${escapeHtml(coverImage)}" alt="${carName}" class="car-img carousel-img-transition" width="960" height="1280" loading="lazy" decoding="async" data-images="${escapeHtml(imageArray.join('&&'))}" data-index="0">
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
            <div class="car-price">${escapeHtml(formattedPrice ?? '')}</div>
            <div class="focus-wa-container">
                <a href="${waLink}" class="focus-wa-btn track-wa-focus" target="_blank">Tanya di WhatsApp</a>
            </div>
        </div>
    `;
}

// Baca file statis hasil deploy (pengganti fs.readFileSync, karena tidak ada filesystem)
async function readAsset(env, request, pathname) {
    const response = await env.ASSETS.fetch(new URL(pathname, request.url));
    if (!response.ok) throw new Error(`Aset ${pathname} gagal dibaca: ${response.status}`);
    return response;
}

// Ambil data dari Apps Script dengan timeout dan 1x retry
async function fetchCars(attempts = 2) {
    for (let i = 1; i <= attempts; i++) {
        try {
            const response = await fetch(APPS_SCRIPT_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
            if (!response.ok) throw new Error(`Status ${response.status}`);
            const data = await response.json();
            // Tolak respons error berbentuk objek supaya tidak meracuni cache
            if (!Array.isArray(data)) throw new Error("Format data bukan array");
            return data;
        } catch (err) {
            console.error(`Fetch percobaan ${i} gagal:`, err.message);
            if (i === attempts) throw err;
        }
    }
}

// Ambil data terbaru lalu simpan ke cache edge beserta waktu pengambilannya
async function refreshCache(cacheKey) {
    const data = await fetchCars();
    const body = JSON.stringify({ data, savedAt: Date.now() });
    await caches.default.put(cacheKey, new Response(body, {
        headers: { "Cache-Control": `max-age=${STALE_SECONDS}` },
    }));
    return data;
}

// Stale-while-revalidate manual: data lama langsung dipakai,
// pembaruannya dikerjakan di belakang layar lewat waitUntil()
async function getCarsData(context) {
    const cacheKey = new URL("/__cache/cars", context.request.url).toString();
    const cached = await caches.default.match(cacheKey);
    if (!cached) return refreshCache(cacheKey);

    const { data, savedAt } = await cached.json();
    if (Date.now() - savedAt > FRESH_MS) {
        context.waitUntil(refreshCache(cacheKey).catch(err => console.error("Refresh gagal:", err.message)));
    }
    return data;
}

export async function onRequestGet(context) {
    const { env, request } = context;
    // Pakai "/template" (tanpa .html): Pages me-redirect URL berakhiran .html
    const [rawTemplate, css] = await Promise.all([
        readAsset(env, request, "/template").then(r => r.text()),
        readAsset(env, request, "/style.min.css").then(r => r.text()),
    ]);
    // Sisipkan CSS langsung ke HTML supaya tidak ada request yang memblokir render
    const template = rawTemplate.replace(
        '<link rel="stylesheet" href="style.css">',
        () => `<style>${css}</style>`
    );

    // "no-transform" melarang proxy Cloudflare mengubah HTML,
    // jadi script beacon tidak bisa disisipkan otomatis
    const headers = {
        "Content-Type": "text/html; charset=utf-8",
        // Tetap cegah proxy menyisipkan script beacon
        "Cache-Control": "public, max-age=0, must-revalidate, no-transform",
        // Runtime Workers otomatis meng-gzip body sesuai header ini,
        // jadi JANGAN kompres manual lagi (nanti terkompres dua kali)
        "Content-Encoding": "gzip",
    };

    try {
        const [cars, manifest] = await Promise.all([
            getCarsData(context),
            readAsset(env, request, "/assets/manifest.json").then(r => r.json()),
        ]);
        const manifestByName = new Map(
            (manifest.cars || []).map(car => [normalizeName(car.name), car])
        );
        const cardsHTML = cars.map(car => renderCarCard(car, manifestByName)).join("");

        // Replacer berupa fungsi agar karakter "$" dari data Sheet tidak ditafsirkan replace()
        const html = template
            .replace(
                '<div id="car-showcase-grid" class="car-grid" style="display: none;"></div>',
                () => `<div id="car-showcase-grid" class="car-grid grid-loaded" style="display: grid;">${cardsHTML}</div>`
            )
            .replace(
                '<div id="loading-element" class="loading-status">',
                () => '<div id="loading-element" class="loading-status" style="display: none;">'
            );

        return new Response(html, { headers });
    } catch (err) {
        // Fallback: kirim template polos, script.js akan fetch dari browser
        console.error("SSR gagal:", err.message);
        return new Response(template, { headers: { ...headers, "Cache-Control": "no-store" } });
    }
}