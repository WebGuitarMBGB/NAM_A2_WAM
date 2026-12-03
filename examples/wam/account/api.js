// Same-origin JSON client for the Rails account API. Authentication rides on
// the httpOnly session cookie; writes carry the CSRF token from the page's
// <meta name="csrf-token">, refreshed whenever the server rotates it.
export class ApiError extends Error {
  constructor(message, status, body = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export default class AccountApi {
  constructor({document = globalThis.document, fetchImpl = globalThis.fetch?.bind(globalThis)} = {}) {
    this.document = document;
    this.fetch = fetchImpl;
  }

  // Only a Rails-rendered page has a CSRF meta tag; the static distribution
  // and the Node dev server run without accounts.
  get available() { return Boolean(this.csrfMeta); }
  get csrfMeta() { return this.document?.querySelector?.('meta[name="csrf-token"]') || null; }
  get csrfToken() { return this.csrfMeta?.getAttribute('content') || ''; }
  set csrfToken(value) { if (value) this.csrfMeta?.setAttribute('content', value); }

  initialUser() {
    try { return JSON.parse(this.document?.getElementById?.('currentUser')?.textContent || 'null'); }
    catch { return null; }
  }

  // body: a JSON value, or FormData (multipart, for audio uploads).
  async request(method, path, body) {
    const headers = {'Accept': 'application/json'};
    const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
    if (method !== 'GET') headers['X-CSRF-Token'] = this.csrfToken;
    if (body !== undefined && !multipart) headers['Content-Type'] = 'application/json';
    const response = await this.fetch(path, {method, headers, credentials: 'same-origin', cache: 'no-store',
      body: body === undefined || multipart ? body : JSON.stringify(body)});
    const data = response.status === 204 ? null : await response.json().catch(() => null);
    if (data?.csrfToken) this.csrfToken = data.csrfToken;
    if (!response.ok) {
      const message = data?.error || (response.status === 401 ? 'Sign in to continue.' : `Request failed (${response.status})`);
      throw new ApiError(message, response.status, data);
    }
    return data;
  }

  me() { return this.request('GET', '/api/me'); }
  requestSignIn(email) { return this.request('POST', '/sign_in', {email}); }
  signOut() { return this.request('DELETE', '/session'); }
  updateProfile({firstName, lastName}) { return this.request('PATCH', '/api/profile', {firstName, lastName}); }

  listPresets() { return this.request('GET', '/api/presets'); }
  getPreset(id) { return this.request('GET', `/api/presets/${encodeURIComponent(id)}`); }
  createPreset(name, state, {requestId} = {}) { return this.request('POST', '/api/presets', {name, state, ...(requestId?{requestId}:{})}); }
  updatePreset(id, attributes) { return this.request('PATCH', `/api/presets/${encodeURIComponent(id)}`, attributes); }
  deletePreset(id) { return this.request('DELETE', `/api/presets/${encodeURIComponent(id)}`); }

  listFavorites(kind) { return this.request('GET', `/api/favorites?kind=${encodeURIComponent(kind)}`); }
  saveFavorite(kind, assetRef, metadata) { return this.request('POST', '/api/favorites', {kind, assetRef, metadata}); }
  deleteFavorite(kind, assetRef) {
    return this.request('DELETE', `/api/favorites?kind=${encodeURIComponent(kind)}&assetRef=${encodeURIComponent(assetRef)}`);
  }

  // Projects: owned ones and those shared with the user, with a role.
  listProjects() { return this.request('GET', '/api/projects'); }
  getProject(id) { return this.request('GET', projectPath(id)); }
  importBacking(attributes, audio = null) { return this.request('POST', '/api/projects/from_backing', trackBody(attributes, audio)); }
  createProject(attributes) { return this.request('POST', '/api/projects', attributes); }
  updateProject(id, attributes) { return this.request('PATCH', projectPath(id), attributes); }
  deleteProject(id) { return this.request('DELETE', projectPath(id)); }

  // attributes: camelCase track fields; audio: a File, sent as multipart.
  createTrack(projectId, attributes, audio = null) {
    return this.request('POST', `${projectPath(projectId)}/tracks`, trackBody(attributes, audio));
  }
  updateTrack(projectId, id, attributes, audio = null) {
    return this.request('PATCH', `${projectPath(projectId)}/tracks/${encodeURIComponent(id)}`, trackBody(attributes, audio));
  }
  saveRecording(projectId, id, metadata, audio, expectedUpdatedAt, replaceChecksum = null) {
    const body = new FormData();
    body.append('metadata', JSON.stringify(metadata)); body.append('expectedUpdatedAt', expectedUpdatedAt);
    if(replaceChecksum)body.append('replaceChecksum',replaceChecksum);
    body.append('audio', audio, audio.name);
    return this.request('POST', `${projectPath(projectId)}/tracks/${encodeURIComponent(id)}/recording`, body);
  }
  restoreRecording(projectId,id,versionId,expectedUpdatedAt,expectedChecksum=null) { return this.request('PATCH', `${projectPath(projectId)}/tracks/${encodeURIComponent(id)}/recording_version`, {versionId,expectedUpdatedAt,expectedChecksum}); }
  setTrackVisibility(projectId, command) { return this.request('PATCH', `${projectPath(projectId)}/tracks/visibility`, command); }
  restoreTrack(projectId, id) { return this.request('PATCH', `${projectPath(projectId)}/tracks/${encodeURIComponent(id)}/restore`); }
  deleteTrack(projectId, id) { return this.request('DELETE', `${projectPath(projectId)}/tracks/${encodeURIComponent(id)}`); }
  // A member's own mix of a track they cannot edit ({volume, pan, mute, solo}; null = shared value).
  setTrackMix(projectId, id, mix) { return this.request('PATCH', `${projectPath(projectId)}/tracks/${encodeURIComponent(id)}/mix`, mix); }
  resetTrackMix(projectId, id) { return this.request('DELETE', `${projectPath(projectId)}/tracks/${encodeURIComponent(id)}/mix`); }
  reorderTracks(projectId, ids) { return this.request('PATCH', `${projectPath(projectId)}/tracks/order`, {ids}); }
  // The account preset of a track, {id, name, state}: shared viewers can read it too.
  getTrackPreset(projectId, id) { return this.request('GET', `${projectPath(projectId)}/tracks/${encodeURIComponent(id)}/preset`); }

  createSeparation(projectId, attributes) { return this.request('POST', `${projectPath(projectId)}/separations`, attributes); }
  uploadSeparationPart(projectId, id, role, mix, audio) {
    // A stem is Ogg Opus, or Float32 WAV where the browser cannot encode Opus (StemEncoder).
    const opus = audio?.type === 'audio/ogg';
    const body = audio ? trackBody(mix, new File([audio], `${role}.${opus ? 'ogg' : 'wav'}`, {type: opus ? 'audio/ogg' : 'audio/wav'})) : mix;
    return this.request('PUT', `${projectPath(projectId)}/separations/${id}/parts/${encodeURIComponent(role)}`, body);
  }
  publishSeparation(projectId, id) { return this.request('POST', `${projectPath(projectId)}/separations/${id}/publish`, {}); }
  activateSeparation(projectId, id) { return this.request('PATCH', `${projectPath(projectId)}/separations/active`, {id}); }
  discardSeparation(projectId, id) { return this.request('DELETE', `${projectPath(projectId)}/separations/${id}`); }

  audioImportCapabilities() { return this.request('GET', '/api/audio_imports/capabilities'); }
  listAudioImports() { return this.request('GET', '/api/audio_imports'); }
  startAudioImport(url, destination = {}) { return this.request('POST', '/api/audio_imports', {url, ...destination}); }
  getAudioImport(id) { return this.request('GET', `/api/audio_imports/${encodeURIComponent(id)}`); }
  cancelAudioImport(id) { return this.request('DELETE', `/api/audio_imports/${encodeURIComponent(id)}`); }

  listBackingTracks() { return this.request('GET', '/api/backing_tracks'); }
  // Backing tracks uploaded in Play, private to their creator; ids are the library's "upload-<id>".
  createBackingTrack(name, audio, duration = null) { return this.request('POST', '/api/backing_tracks', trackBody({name, duration}, audio)); }
  renameBackingTrack(id, name) { return this.request('PATCH', backingTrackPath(id), {name}); }
  deleteBackingTrack(id) { return this.request('DELETE', backingTrackPath(id)); }
  createMix(projectId, attributes, audio) {
    return this.request('POST', `${projectPath(projectId)}/mixes`, trackBody({...attributes, manifest:JSON.stringify(attributes.manifest)}, new File([audio], 'studio-mix.mp3', {type:'audio/mpeg'})));
  }

  listShares(projectId) { return this.request('GET', `${projectPath(projectId)}/shares`); }
  shareProject(projectId, email, role = 'viewer') { return this.request('POST', `${projectPath(projectId)}/shares`, {email, role}); }
  updateShare(projectId, id, role) { return this.request('PATCH', `${projectPath(projectId)}/shares/${encodeURIComponent(id)}`, {role}); }
  unshareProject(projectId, id) { return this.request('DELETE', `${projectPath(projectId)}/shares/${encodeURIComponent(id)}`); }
  // Invitations: emails with no account yet, listed by shareProject's answer ({pending: true}) and the project payload.
  updateInvitation(projectId, id, role) { return this.request('PATCH', `${projectPath(projectId)}/invitations/${encodeURIComponent(id)}`, {role}); }
  cancelInvitation(projectId, id) { return this.request('DELETE', `${projectPath(projectId)}/invitations/${encodeURIComponent(id)}`); }
  // A member removes their own access.
  leaveProject(projectId) { return this.request('DELETE', `${projectPath(projectId)}/shares/mine`); }

  saveProjectTablature(projectId, {file = null, fileName = '', title = '', barCount = 0, visibleTrackIndices = [], viewState = {}, alignment = null} = {}) {
    if (file) {
      const form = new FormData();
      form.append('file', file, fileName || file.name || 'tablature.gp');
      form.append('fileName', fileName || file.name || 'tablature.gp');
      form.append('title', title || '');
      form.append('barCount', String(barCount || 0));
      form.append('visibleTrackIndices', JSON.stringify(visibleTrackIndices || []));
      form.append('viewState', JSON.stringify(viewState || {}));
      form.append('alignment', alignment ? JSON.stringify(alignment) : '');
      return this.request('PUT', `${projectPath(projectId)}/tablature`, form);
    }
    return this.request('PUT', `${projectPath(projectId)}/tablature`, {
      title,
      barCount,
      visibleTrackIndices,
      viewState,
      alignment,
    });
  }
  deleteProjectTablature(projectId) { return this.request('DELETE', `${projectPath(projectId)}/tablature`); }

  updatePreferences(values) { return this.request('PATCH', '/api/preferences', values); }
  importLocalData(data) { return this.request('POST', '/api/import', data); }
}

const projectPath = (id) => `/api/projects/${encodeURIComponent(id)}`;
const backingTrackPath = (id) => `/api/backing_tracks/${encodeURIComponent(String(id).replace(/^upload-/, ''))}`;

// Multipart only when a file is sent; null values become empty fields, which
// Rails reads as nil.
function trackBody(attributes, audio) {
  if (!audio) return attributes;
  const form = new FormData();
  for (const [key, value] of Object.entries(attributes)) form.append(key, value ?? '');
  form.append('audio', audio, audio.name);
  return form;
}
