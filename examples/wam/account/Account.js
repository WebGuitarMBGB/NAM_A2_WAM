// Current account state for the rack tab. Emits "change" when the user signs
// in or out here, or in another tab (BroadcastChannel from the sign-in page
// or from another rack tab), without reloading the page, or when a tab shown
// again finds another user behind the shared cookie, and "profile" when the
// same user's name changes.
export const ACCOUNT_CHANNEL = 'nam-a2-wam.account';

export default class Account extends EventTarget {
  constructor({api, BroadcastChannelImpl = globalThis.BroadcastChannel, document = globalThis.document, window = globalThis.window} = {}) {
    super();
    this.api = api;
    this.user = api.initialUser();
    this.channel = typeof BroadcastChannelImpl === 'function' ? new BroadcastChannelImpl(ACCOUNT_CHANNEL) : null;
    if (this.channel) this.channel.onmessage = (event) => {
      if (['signed-in', 'signed-out', 'profile'].includes(event.data?.type)) this.refresh().catch(() => {});
      // Lets the sign-in tab know a rack is open, so it closes instead of opening another one.
      if (event.data?.type === 'signed-in') this.channel.postMessage({type: 'rack-open'});
    };
    // A tab Chrome froze in the background, or one restored from the
    // back/forward cache, misses those messages while the cookie may now be
    // another user's: it checks again when it is shown.
    if (api?.available) {
      const resync = () => { this.resync().catch(() => {}); };
      document?.addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'visible') resync(); });
      window?.addEventListener?.('pageshow', (event) => { if (event.persisted) resync(); });
    }
  }

  // One /api/me at a time, however many show events arrive.
  resync() {
    this.resyncing ??= this.refresh().finally(() => { this.resyncing = null; });
    return this.resyncing;
  }

  get signedIn() { return Boolean(this.user); }

  // remote: the server reported the change (another tab signed in or out), not this tab.
  setUser(user, {announce = false, remote = false} = {}) {
    const previous = this.user;
    this.user = user || null;
    if (announce) this.channel?.postMessage({type: this.user ? 'signed-in' : 'signed-out'});
    if (previous?.id !== this.user?.id) this.dispatchEvent(new CustomEvent('change', {detail: {previous, user: this.user, remote}}));
    else if (previous && (previous.firstName !== this.user.firstName || previous.lastName !== this.user.lastName)) {
      this.dispatchEvent(new CustomEvent('profile', {detail: {user: this.user}}));
    }
  }

  // Renames the signed-in user here and in the other rack tabs.
  async updateProfile(names) {
    const {user} = await this.api.updateProfile(names);
    this.setUser(user);
    this.channel?.postMessage({type: 'profile'});
    return user;
  }

  // Also refreshes the CSRF token (a sign-in elsewhere rotates the session).
  async refresh() {
    const {user} = await this.api.me();
    this.setUser(user, {remote: true});
    return user;
  }

  updatePreference(key, value) {
    if (!this.user) return Promise.resolve();
    this.user.preferences = {...this.user.preferences, [key]: value};
    return this.api.updatePreferences({[key]: value});
  }
}

// What a tab says when its account changed elsewhere: the session cookie is
// shared, so signing in another account in any tab switches this one too.
export function accountChangeMessage({previous, user}) {
  if (!user) return 'Signed out';
  return previous ? `Now signed in as ${user.email}` : `Signed in as ${user.email}`;
}
