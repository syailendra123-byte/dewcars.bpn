import { onRequestGet } from "../functions/index.js";

export default {
    async fetch(request, env, ctx) {
        const { pathname } = new URL(request.url);

        if (pathname === "/" && request.method === "GET") {
            return onRequestGet({ request, env, waitUntil: ctx.waitUntil.bind(ctx) });
        }

        return env.ASSETS.fetch(request);
    },
};
