import { installJsdomFetchGuard } from "./jsdom-fetch-guard.ts";

// Block real network fetch calls in jsdom unit tests (card
// vertex-web-unit-fetch-guard): unstubbed default gateways otherwise open real
// sockets to localhost and settle after jsdom teardown.
installJsdomFetchGuard(globalThis);
