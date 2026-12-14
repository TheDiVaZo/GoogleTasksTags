interface ColumnPosition {
  body: HTMLElement;
  top: number;
}

/** Positions belong to one board, even while Google removes its workspace from the page. */
export class BoardScroll {
  private left = 0;
  private columns = new Map<string, ColumnPosition>();

  constructor(private readonly host: HTMLElement) {
    // The workspace can disappear before the extension gets a chance to read the DOM.
    host.addEventListener('scroll', () => {
      if (host.isConnected) this.left = host.scrollLeft;
    });
  }

  renameColumn(from: string, to: string): void {
    const column = this.columns.get(from);
    if (!column || this.columns.has(to)) return;
    this.columns.delete(from);
    this.columns.set(to, column);
  }

  /** Read before a synchronous redraw, including scrolls whose event is still queued. */
  capture(): void {
    if (!this.host.isConnected || !this.host.getClientRects().length) return;
    this.left = this.host.scrollLeft;
    for (const column of this.columns.values()) column.top = column.body.scrollTop;
  }

  replace(content: Node, bodies: ReadonlyMap<string, HTMLElement>, reset: boolean): void {
    const previous = this.columns;
    this.columns = new Map();
    for (const [key, body] of bodies) {
      const column = { body, top: reset ? 0 : previous.get(key)?.top ?? 0 };
      body.addEventListener('scroll', () => {
        if (body.isConnected) column.top = body.scrollTop;
      });
      this.columns.set(key, column);
    }
    this.host.replaceChildren(content);
    // Write after insertion so Chrome can clamp to the new bounds before the next paint.
    if (this.left) this.host.scrollLeft = reset ? 0 : this.left;
    if (reset) this.left = 0;
    for (const { body, top } of this.columns.values()) {
      if (top) body.scrollTop = top;
    }
  }
}
