import { flag } from "./attributes.js";
export const finite = animation => {
  const end = animation.effect?.getComputedTiming().endTime;
  return typeof end === "number" && Number.isFinite(end);
};
export const frameOf = view => f => {
  if (view === null) setTimeout(f, 0);else view.requestAnimationFrame(f);
};
export const whenFinished = (elements, frame, live, done) => {
  if (!live()) return;
  const running = elements().flatMap(element => element?.getAnimations?.() ?? []).filter(finite);
  Promise.all(running.map(animation => animation.finished)).then(() => {
    if (live()) done();
  }, () => frame(() => whenFinished(elements, frame, live, done)));
};
export const statusOf = (model, props) => props.open ? model.started ? null : "starting" : model.mounted ? "ending" : null;
export const transitionAttrs = (builder, open, status) => builder.attrs({
  "data-open": flag(open),
  "data-closed": flag(!open),
  "data-starting-style": flag(status === "starting"),
  "data-ending-style": flag(status === "ending")
});
const waits = phase => phase.open ? phase.started ? true : undefined : phase.mounted && !phase.holdExit ? false : undefined;
export const settling = (node, element, frame, done) => {
  let generation = 0;
  const settle = open => {
    const mine = ++generation;
    frame(() => whenFinished(() => [element()], frame, () => mine === generation && node.isConnected, () => done(open)));
  };
  const cancel = () => {
    generation++;
  };
  return {
    follow: (previous, next) => {
      const wait = waits(next);
      if (wait === waits(previous)) return;
      if (wait === undefined) cancel();else settle(wait);
    },
    cancel
  };
};
