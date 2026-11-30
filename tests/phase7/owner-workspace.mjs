// A fake Studio workspace with the role API of ProjectsWorkspace, derived from
// its `owned` flag as for payloads without permissions: the owner adds and
// edits every track, anyone else none. Read live, so tests can flip `owned`.
export function ownerWorkspace(workspace) {
  return Object.defineProperties(workspace, {
    canAddTracks: {configurable: true, get() { return Boolean(this.owned); }},
    canEditTrack: {configurable: true, writable: true, value(track) { return Boolean(this.owned && track); }},
  });
}
