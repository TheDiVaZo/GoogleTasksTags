import { afterEach, describe, expect, it, vi } from 'vitest';
import { Navigation } from '../integration/Navigation';
import { DEFAULT_SETTINGS } from '../settings/settingsSchema';

describe('custom tab visibility', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the lists board open when other tabs are hidden and exits it when disabled', () => {
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    const onChange = vi.fn();
    const nav = new Navigation(onChange);
    nav.setActiveTab('lists');
    const listsOnly = { ...DEFAULT_SETTINGS, showSearchTab: false, showTagsTab: false };
    nav.setVisibilitySettings(listsOnly);
    expect(nav.getActiveTab()).toBe('lists');
    nav.setVisibilitySettings({ ...listsOnly, showListsTab: false });
    expect(nav.getActiveTab()).toBeNull();
    expect(onChange.mock.calls).toEqual([['lists'], [null]]);
  });
});
