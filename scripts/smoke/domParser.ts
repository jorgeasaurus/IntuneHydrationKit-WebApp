// @ts-expect-error -- jsdom has no type declarations here (@types/jsdom is not installed).
import { JSDOM } from "jsdom";

/** The DOMParser of jsdom, for code that runs in Node, where there is none. jsdom is a devDependency. */
export const JsdomDOMParser: typeof DOMParser = new JSDOM().window.DOMParser;
