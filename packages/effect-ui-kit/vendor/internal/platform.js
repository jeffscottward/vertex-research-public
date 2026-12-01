const agentPlatform = view => view.navigator.userAgentData?.platform;
export const isAndroid = view => view !== null && (agentPlatform(view) === "Android" || /android/i.test(view.navigator.userAgent));
export const isIOS = view => {
  if (view === null) return false;
  const platform = view.navigator.platform.toLowerCase();
  // An iPad reports itself as a Mac, with a touch screen.
  return /^i(os$|p)/.test(platform) || platform === "macintel" && view.navigator.maxTouchPoints > 1;
};
export const isWebKit = view => view?.CSS?.supports?.("-webkit-backdrop-filter:none") === true;
export const isGecko = view => view !== null && !isWebKit(view) && /firefox/i.test(view.navigator.userAgent);
export const isMac = view => view !== null && (agentPlatform(view) === "macOS" || /^mac/i.test(view.navigator.platform) && view.navigator.maxTouchPoints <= 1);
