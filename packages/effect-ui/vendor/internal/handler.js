export const handle = (handler, payload) => typeof handler === "function" ? handler(payload) : handler;
