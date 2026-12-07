import { describe, expect, it } from "vitest";
import { createResponseSequence } from "./latest-response";

describe("createResponseSequence", () => {
  it("hands out strictly increasing tokens", () => {
    const sequence = createResponseSequence();
    const first = sequence.begin();
    const second = sequence.begin();
    expect(second).toBeGreaterThan(first);
  });

  it("invalidates every earlier token as soon as a new one is claimed", () => {
    const sequence = createResponseSequence();
    const first = sequence.begin();
    expect(sequence.isCurrent(first)).toBe(true);

    const second = sequence.begin();
    expect(sequence.isCurrent(first)).toBe(false);
    expect(sequence.isCurrent(second)).toBe(true);
  });

  it("keeps the newest token current until the next claim", () => {
    const sequence = createResponseSequence();
    const first = sequence.begin();
    expect(sequence.isCurrent(first)).toBe(true);
    expect(sequence.isCurrent(first)).toBe(true);
  });

  it("is independent between instances", () => {
    const listSequence = createResponseSequence();
    const detailSequence = createResponseSequence();
    const listToken = listSequence.begin();
    detailSequence.begin();
    expect(listSequence.isCurrent(listToken)).toBe(true);
  });
});
