import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import * as matchers from "@testing-library/jest-dom/matchers";
import { afterEach, expect } from "vitest";

const domMatchers =
  "default" in matchers && matchers.default && typeof matchers.default === "object"
    ? (matchers.default as unknown as typeof matchers)
    : matchers;

expect.extend(domMatchers);

afterEach(() => {
  cleanup();
});
