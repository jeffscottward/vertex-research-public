import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as queryCore from "../../internal/queryCore.js";
import * as Html from "../Html.js";
import * as files from "./files.js";
import * as frames from "./frames.js";
import * as globalEvents from "./globalEvents.js";
import * as images from "./images.js";
import * as mediaQueries from "./mediaQueries.js";
import * as modals from "./modals.js";
import { noteKey, payloadOf } from "./payload.js";
const signals = document => {
  const view = document.defaultView;
  const visibility = queryCore.makeSignal(document.visibilityState !== "hidden");
  const connectivity = queryCore.makeSignal(view?.navigator?.onLine !== false);
  const onVisibility = () => visibility.set(document.visibilityState !== "hidden");
  const onOnline = () => connectivity.set(true);
  const onOffline = () => connectivity.set(false);
  document.addEventListener("visibilitychange", onVisibility);
  view?.addEventListener("online", onOnline);
  view?.addEventListener("offline", onOffline);
  return {
    visibility,
    connectivity,
    dispose: () => {
      document.removeEventListener("visibilitychange", onVisibility);
      view?.removeEventListener("online", onOnline);
      view?.removeEventListener("offline", onOffline);
    }
  };
};
const isInput = (event, view) => event.isTrusted && (event instanceof view.MouseEvent || event instanceof view.KeyboardEvent || typeof view.TouchEvent === "function" && event instanceof view.TouchEvent);
const globalEventsOf = (document, held) => ({
  listen: (target, name, {
    capture,
    custom
  }, listener) => {
    const on = target === "document" ? document : document.defaultView;
    if (on === null) return () => {};
    const view = document.defaultView;
    const f = event => view !== null && held() && isInput(event, view) ? undefined : listener({
      ...(custom === true ? {
        detail: event.detail ?? null
      } : payloadOf(name, event, event.target, document.documentElement, undefined)),
      defaultPrevented: event.defaultPrevented,
      timeStamp: event.timeStamp,
      modal: modals.open(document)
    }, () => event.preventDefault());
    // Each subscription needs its own listener; browsers deduplicate shared callbacks.
    const note = !custom && name === "keyup" ? event => noteKey(event) : undefined;
    if (note !== undefined) {
      on.addEventListener("keydown", note, true);
      on.addEventListener("keyup", note, true);
    }
    on.addEventListener(name, f, {
      capture
    });
    return () => {
      on.removeEventListener(name, f, {
        capture
      });
      if (note !== undefined) {
        on.removeEventListener("keydown", note, true);
        on.removeEventListener("keyup", note, true);
      }
    };
  }
});
const framesOf = document => {
  const view = document.defaultView;
  return {
    now: () => view?.performance.now() ?? 0,
    listen: listener => {
      if (view === null || typeof view.requestAnimationFrame !== "function") {
        return () => {};
      }
      const frame = time => {
        id = view.requestAnimationFrame(frame);
        listener(time);
      };
      let id = view.requestAnimationFrame(frame);
      return () => view.cancelAnimationFrame(id);
    }
  };
};
const mediaQueriesOf = document => {
  const view = document.defaultView;
  if (view === null || typeof view.matchMedia !== "function") {
    return mediaQueries.silent;
  }
  return {
    matches: query => view.matchMedia(query).matches,
    listen: (query, listener) => {
      const list = view.matchMedia(query);
      const onChange = event => listener(event.matches);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    }
  };
};
/** @internal */
export const make = (document, htmlHost, held) => Effect.suspend(() => {
  const signal = signals(document);
  const context = Context.make(Html.Host, htmlHost).pipe(Context.add(queryCore.Visibility, signal.visibility), Context.add(queryCore.Connectivity, signal.connectivity), Context.add(globalEvents.GlobalEvents, globalEventsOf(document, held)), Context.add(frames.AnimationFrames, framesOf(document)), Context.add(mediaQueries.MediaQueries, mediaQueriesOf(document)), Context.add(images.Images, {
    load: source => images.loader(document, source)
  }), Context.add(files.Files, {
    pick: options => files.browser.pick(document, htmlHost, options),
    download: file => files.browser.download(document, file)
  }));
  return Effect.as(Effect.addFinalizer(() => Effect.sync(signal.dispose)), context);
});
