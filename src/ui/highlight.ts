import { TaskSearchService } from '../domain/TaskSearchService';

const searchService = new TaskSearchService();

/**
 * Renders text safely into a DocumentFragment, wrapping every case-insensitive
 * occurrence of `query` in `<mark class="gtt-highlight">`.
 */
export function renderHighlightedText(text: string, query: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  if (!text) {
    return fragment;
  }

  const ranges = searchService.findMatchRanges(text, query);
  if (ranges.length === 0) {
    fragment.appendChild(document.createTextNode(text));
    return fragment;
  }

  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) {
      fragment.appendChild(document.createTextNode(text.slice(cursor, range.start)));
    }
    const mark = document.createElement('mark');
    mark.className = 'gtt-highlight';
    mark.textContent = text.slice(range.start, range.end);
    fragment.appendChild(mark);
    cursor = range.end;
  }

  if (cursor < text.length) {
    fragment.appendChild(document.createTextNode(text.slice(cursor)));
  }

  return fragment;
}
