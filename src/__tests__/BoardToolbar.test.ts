import { afterEach, expect, it, vi } from 'vitest';
import { defaultBoardSettings } from '../domain/BoardView';
import { logger } from '../shared/Logger';
import type { LogEntry } from '../shared/LogTypes';
import { BoardToolbar } from '../ui/BoardToolbar';

const validate = vi.fn();
vi.mock('../ui/BoardRuleEditor', () => ({
  BoardRuleEditor: class { root = new Part(); validate = validate; },
}));

class Part extends EventTarget {
  className = '';
  classList = { contains: (name: string) => this.className.split(' ').includes(name) };
  parentElement?: Part;
  style = {};
  getBoundingClientRect() { return { right: 100, bottom: 60 }; }
  append(...nodes: (Part | string)[]) {
    for (const node of nodes) if (node instanceof Part) node.parentElement = this;
  }
  appendChild(node: Part) { this.append(node); }
  setAttribute() {}
  hidePopover() {}
}

afterEach(() => vi.unstubAllGlobals());

it.each([
  { id: 'native', panel: 'filter', source: 'native' },
  { id: 'tags', panel: 'sort', source: 'board' },
] as const)('logs only a validated $panel application on $id, without values', ({ id, panel, source }) => {
  const nodes: Part[] = [];
  const create = () => {
    const node = new Part();
    nodes.push(node);
    return node;
  };
  vi.stubGlobal('document', { createElement: create, createElementNS: create, querySelector: () => null });
  vi.stubGlobal('window', new EventTarget());
  const settings = defaultBoardSettings(id);
  settings.filters.children.push({ field: 'tags', operator: 'any', value: ['private-tag'] });
  const onApply = vi.fn();
  const toolbar = new BoardToolbar({
    id, getSettings: () => settings, onApply, getQuery: () => 'private-query',
    onQueryChange: vi.fn(), getTags: () => ['private-tag'], getLists: () => [],
  });
  const events: LogEntry[] = [];
  const disconnect = logger.connect(entry => events.push(entry), 'content');
  try {
    const popup = nodes.find(node => node.classList.contains('gtt-board-' + panel + '-popup'))!;
    popup.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState: 'open' }));
    const apply = nodes.find(node => node.classList.contains('gtt-board-apply'))!;
    validate.mockReturnValueOnce(false).mockReturnValueOnce(true);
    apply.dispatchEvent(new Event('click'));
    expect(events).toHaveLength(0);
    apply.dispatchEvent(new Event('click'));
    expect(onApply).toHaveBeenCalledOnce();
    expect(events).toMatchObject([{ operation: 'board.' + panel, stage: 'applied', source, board: id }]);
    expect(JSON.stringify(events)).not.toContain('private');
  } finally {
    toolbar.dispose();
    disconnect();
  }
});
