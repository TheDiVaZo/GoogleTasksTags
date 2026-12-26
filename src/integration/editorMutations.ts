/** ModalManager mounts each editor, subtask and confirmation dialog directly under body. */
export function isEditorMutation(record: MutationRecord): boolean {
  if (record.target !== document.body) {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    return !!target?.closest('.gtt-editor');
  }

  // Opening and closing target body itself. Keep mixed records from Google's UI.
  if (record.type !== 'childList') return false;
  const changed = [...record.addedNodes, ...record.removedNodes];
  return changed.length > 0 && changed.every(node => node instanceof Element && node.matches('.gtt-editor'));
}
