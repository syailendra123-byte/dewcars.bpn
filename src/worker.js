// src/worker.js
// Pintu masuk Cloudflare Workers: route "/" dirender server, sisanya file statis.
import { onRequestGet } from "../functions/index.js";

export default {
    async fetch(request, env, ctx) {
        const { pathname } = new URL(request.url);

        if (pathname === "/" && request.method === "GET") {
            // Samakan bentuk "context" dengan Pages supaya functions/index.js tidak perlu diubah
            return onRequestGet({ request, env, waitUntil: ctx.waitUntil.bind(ctx) });
        }

        return env.ASSETS.fetch(request);
    },
};
