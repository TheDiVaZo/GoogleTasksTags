import { describe, expect, it } from 'vitest';
import { dropIndex, edgeSpeed } from '../ui/horizontalDrag';

describe('horizontal reordering', () => {
  it('switches insertion gaps only at column midpoints in either direction', () => {
    const centers = [100, 320, 540, 760, 980];
    expect(dropIndex(2, centers, 321)).toBe(2);
    expect(dropIndex(2, centers, 759)).toBe(2);
    expect(dropIndex(2, centers, 320)).toBe(1);
    expect(dropIndex(2, centers, 760)).toBe(3);
    expect(dropIndex(2, centers, 0)).toBe(0);
    expect(dropIndex(2, centers, 1100)).toBe(4);
  });

  it('uses the same insertion gap on either side of the space between columns', () => {
    const centers = [100, 320, 540, 760];
    for (const x of [400, 460]) {
      expect(dropIndex(0, centers, x)).toBe(1);
      expect(dropIndex(3, centers, x)).toBe(2);
    }
  });

  it('accelerates towards either edge and stops in the middle or outside the board', () => {
    for (const width of [100, 1000]) {
      expect(edgeSpeed(-1, width)).toBe(0);
      expect(edgeSpeed(width + 1, width)).toBe(0);
      expect(edgeSpeed(width / 2, width)).toBe(0);
      expect(edgeSpeed(0, width)).toBeLessThan(edgeSpeed(10, width));
      expect(edgeSpeed(10, width)).toBeLessThan(0);
      expect(edgeSpeed(width - 10, width)).toBe(-edgeSpeed(10, width));
      expect(edgeSpeed(width, width)).toBeGreaterThan(edgeSpeed(width - 10, width));
    }
  });
});
