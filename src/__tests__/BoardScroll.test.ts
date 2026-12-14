import { describe, expect, it } from 'vitest';
import { BoardScroll } from '../ui/BoardScroll';

function viewport(): HTMLElement {
  return Object.assign(new EventTarget(), {
    isConnected: true, scrollLeft: 0, scrollTop: 0,
    getClientRects: () => [{}],
    replaceChildren() { this.scrollLeft = 0; },
  }) as unknown as HTMLElement;
}

function board() {
  const host = viewport();
  const scroll = new BoardScroll(host);
  const draw = (keys: string[], reset = false) => {
    const bodies = keys.map(() => viewport());
    scroll.replace(viewport(), new Map(keys.map((key, i) => [key, bodies[i]!])), reset);
    return bodies;
  };
  return { host, scroll, draw };
}

describe('board scrolling', () => {
  it('keeps the latest positions by column identity through successive task updates', () => {
    const { host, draw, scroll } = board();
    const original = draw(['a', 'b']);
    host.scrollLeft = 317;
    original[0]!.scrollTop = 267;
    original[1]!.scrollTop = 700;
    scroll.capture();
    const next = draw(['b', 'c', 'a']);
    expect(host.scrollLeft).toBe(317);
    expect(next.map(body => body.scrollTop)).toEqual([700, 0, 267]);
    // A confirmation can arrive before the scroll event for the new position.
    next[0]!.scrollTop = 33;
    next[2]!.scrollTop = 0;
    scroll.capture();
    expect(draw(['b', 'a']).map(body => body.scrollTop)).toEqual([33, 0]);
  });

  it('remembers user scroll events when Google detaches the workspace before a redraw', () => {
    const { host, draw, scroll } = board();
    const [body] = draw(['a']);
    host.scrollLeft = 220;
    body!.scrollTop = 800;
    host.dispatchEvent(new Event('scroll'));
    body!.dispatchEvent(new Event('scroll'));
    Object.assign(host, { isConnected: false, scrollLeft: 0 });
    Object.assign(body!, { isConnected: false, scrollTop: 0 });
    scroll.capture();
    Object.assign(host, { isConnected: true });
    expect(draw(['a'])[0]!.scrollTop).toBe(800);
    expect(host.scrollLeft).toBe(220);
  });

  it('follows a renamed tag and leaves unrelated or newly created columns alone', () => {
    const { draw, scroll } = board();
    const first = draw(['tag:A', 'tag:B']);
    first[0]!.scrollTop = 200;
    first[1]!.scrollTop = 300;
    scroll.renameColumn('tag:A', 'tag:Z');
    scroll.capture();
    expect(draw(['tag:B', 'tag:Z']).map(body => body.scrollTop)).toEqual([300, 200]);
    scroll.capture();
    expect(draw(['tag:A', 'tag:B']).map(body => body.scrollTop)).toEqual([0, 300]);
  });

  it('starts new search results at the beginning, including in single-column mode', () => {
    const { host, draw, scroll } = board();
    draw(['single'])[0]!.scrollTop = 500;
    host.scrollLeft = 250;
    scroll.capture();
    expect(draw(['single'], true)[0]!.scrollTop).toBe(0);
    expect(host.scrollLeft).toBe(0);
  });
});
