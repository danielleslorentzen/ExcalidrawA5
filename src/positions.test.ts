import { describe, expect, it } from "vitest";
import { between, keysBetween, reposition } from "./positions";

const apply = (items: { id: string; position: string | null }[]) => {
  const keys = reposition(items);
  return items.map((it) => ({ id: it.id, position: keys.get(it.id) ?? it.position! }));
};
const sorted = (items: { position: string }[]) => items.every((it, i) => i === 0 || items[i - 1].position < it.position);

describe("reposition", () => {
  const [a, b, c, d] = keysBetween(null, null, 4);

  it("changes nothing when already in order", () => {
    expect(reposition([{ id: "1", position: a }, { id: "2", position: b }, { id: "3", position: c }]).size).toBe(0);
  });

  it("re-keys only the moved item", () => {
    // Move "4" to the front.
    const items = [
      { id: "4", position: d },
      { id: "1", position: a },
      { id: "2", position: b },
      { id: "3", position: c },
    ];
    const keys = reposition(items);
    expect([...keys.keys()]).toEqual(["4"]);
    expect(sorted(apply(items))).toBe(true);
  });

  it("places new items (no key yet) between their neighbours", () => {
    const items = [
      { id: "1", position: a },
      { id: "new1", position: null },
      { id: "new2", position: null },
      { id: "2", position: b },
    ];
    expect(reposition(items).size).toBe(2);
    expect(sorted(apply(items))).toBe(true);
  });

  it("handles reversed lists", () => {
    const items = [d, c, b, a].map((position, i) => ({ id: String(i), position }));
    expect(sorted(apply(items))).toBe(true);
  });

  it("between works at the ends", () => {
    expect(between(null, a) < a).toBe(true);
    expect(between(d, null) > d).toBe(true);
  });
});
