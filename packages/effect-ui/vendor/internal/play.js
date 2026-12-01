/** @internal */
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Locator from "../testing/Locator.js";
import * as TestHost from "../testing/TestHost.js";
import * as caseRun from "./caseRun.js";
import * as scene from "./scene.js";
import { atSite, callSite } from "./steps.js";
import * as engine from "./story.js";
/** @internal */
export const ancestors = node => {
  const out = [];
  for (let at = node._tag === "Element" ? node : node.parent; at !== undefined; at = at.parent) out.push(at);
  return out;
};
/** @internal */
export class PlayCursor {
  interaction;
  ignored;
  module;
  root;
  settle;
  constructor(module, root, testHost) {
    this.module = module;
    this.root = root;
    this.settle = Effect.provideService(TestHost.settle, TestHost.TestHost, testHost);
  }
  bubbles(_event) {
    return true;
  }
  handlerOn(node, event) {
    const path = ancestors(node);
    return (this.bubbles(event) ? path : path.slice(0, 1)).find(at => Object.hasOwn(at.handlers, event));
  }
  name(step) {
    return `${this.module}.${step}`;
  }
  listed() {
    return {
      children: this.root.container.children
    };
  }
  findOne(locator, step) {
    return engine.findOne({
      all: this.root.all,
      root: this.listed()
    }, locator, this.name(step));
  }
  interact(step, plan) {
    const site = callSite(this[step]);
    return Effect.gen({
      self: this
    }, function* () {
      yield* this.settle;
      yield* Effect.sync(() => atSite(site, () => this.run(step, plan)));
      yield* this.settle;
    });
  }
  checkReady(name) {
    if (this.ignored !== undefined) {
      throw new Error(`${name}: the ${this.ignored} before it produced no message: acknowledge it with expectIgnored()`);
    }
  }
  dispatchEvent(node, event, payload) {
    const target = this.handlerOn(node, event);
    if (target === undefined) return undefined;
    let prevented = event === "submit" || target.eventOptions[event]?.preventDefault === "always";
    let captured;
    const handled = target.dispatch(event, target.handlers[event], payload(), options => {
      if (options.preventDefault === true) prevented = true;
      if (options.capturePointer === true && event === "pointerdown") {
        captured = target;
      }
    });
    return {
      handled,
      prevented,
      captured
    };
  }
  recordInteraction(step, handled) {
    this.interaction = handled ? "handled" : "ignored";
    this.ignored = handled ? undefined : step;
  }
  run(step, plan) {
    const name = this.name(step);
    this.checkReady(name);
    let reached = false;
    let handled = false;
    const events = plan();
    for (const {
      edit,
      event,
      node,
      payload
    } of events) {
      edit?.();
      const fired = this.dispatchEvent(node, event, payload);
      if (fired === undefined) continue;
      reached = true;
      handled ||= fired.handled;
    }
    if (!reached) {
      throw new Error(`${name}: nothing handles "${events[0]?.event}" at ${events[0]?.description}`);
    }
    this.recordInteraction(step, handled);
  }
  one(step, locator, event, payload, edit) {
    return this.interact(step, () => {
      const node = this.findOne(locator, step);
      const value = payload(node);
      return [{
        node,
        description: locator.description,
        event,
        payload: () => value,
        edit: edit === undefined ? undefined : () => edit(node, value)
      }];
    });
  }
  click(target) {
    return this.one("click", typeof target === "string" ? Locator.text(target) : target, "click", () => scene.pointer);
  }
  fire(locator, event, payload = {}) {
    return this.one("fire", locator, event, () => payload);
  }
  expect(locator) {
    return this.expectation(locator, scene.matchers);
  }
  expectation(locator, matchers) {
    return scene.makeExpectation(this.name("expect"), locator, matchers, (check, method) => {
      const site = callSite(method);
      return Effect.andThen(this.settle, Effect.sync(() => atSite(site, () => check(this.root.all(locator), this.root.container, this.listed()))));
    });
  }
  expectIgnored() {
    const site = callSite(this.expectIgnored);
    return Effect.sync(() => atSite(site, () => {
      if (this.interaction !== "ignored") {
        throw new Error(`${this.name("expectIgnored")}: ${this.interaction === undefined ? "no interaction has run" : "the last interaction produced a message"}`);
      }
      this.ignored = undefined;
    }));
  }
  finish(site) {
    return Effect.andThen(Effect.orDie(this.settle), Effect.sync(() => atSite(site, () => {
      if (this.ignored !== undefined) {
        throw new Error(`${this.name("make")}: the last ${this.ignored} produced no message: acknowledge it with expectIgnored()`);
      }
    })));
  }
}
/** @internal */
export const begin = (Ctor, module, make, c) => {
  const site = callSite(make);
  return Effect.gen(function* () {
    const testHost = yield* TestHost.TestHost;
    const root = yield* caseRun.mount(c, TestHost.mount(c.component, c.props, {
      hot: caseRun.session(c)
    }));
    const play = new Ctor(module, root, testHost);
    yield* play.settle;
    yield* Effect.addFinalizer(exit => Exit.isSuccess(exit) ? play.finish(site) : Effect.void);
    return play;
  });
};
