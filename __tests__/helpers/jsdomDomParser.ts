// @ts-expect-error -- jsdom has no type declarations here (@types/jsdom is not installed).
import { JSDOM } from "jsdom";

/** The DOMParser of jsdom, for tests in the node environment, where Node has none. */
export const JsdomDOMParser: typeof DOMParser = new JSDOM().window.DOMParser;
