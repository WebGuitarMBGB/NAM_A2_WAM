import {confirmDialog} from './dialogs.js';

// After sign-in, offer once per account to copy the NAM/IR favorites this
// browser stored as a guest. Local copies are kept. Presets are not part of
// it: on the online rack, saving one needs an account. Amp variant and
// automatic level are not preferences: they belong to the rack state.
const FAVORITES_PER_REQUEST = 10; // NAM favorites embed the model (~300 KB)

const chunks = (items, size) => Array.from({length: Math.ceil(items.length / size)}, (_, index) => items.slice(index * size, (index + 1) * size));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export default class LocalDataImport {
  constructor({account, localFavorites, encodeAsset, storage = globalThis.localStorage, confirm = confirmDialog}) {
    Object.assign(this, {account, localFavorites, encodeAsset, storage, confirm});
  }

  flagKey(user) { return `nam-a2-wam.account.import-offered.${user.id}`; }

  offered(user) { try { return Boolean(this.storage?.getItem(this.flagKey(user))); } catch { return true; } }

  markOffered(user) { try { this.storage?.setItem(this.flagKey(user), new Date().toISOString()); } catch { /* Offer again next time. */ } }

  async collect() {
    const favorites = [];
    for (const [kind, store] of Object.entries(this.localFavorites)) {
      for (const record of await store.list()) favorites.push({kind, assetRef: record.identity, metadata: this.encodeAsset(record.asset)});
    }
    return favorites;
  }

  // Resolves with {favorites} (a count),
  // or null when declined or, for the automatic offer, when there is nothing
  // to import. force: asked from Settings > Account, even if offered before;
  // an empty browser then resolves with zero counts.
  async offer({force = false} = {}) {
    const user = this.account.user;
    if (!user || (!force && this.offered(user))) return null;
    const favorites = await this.collect();
    if (!favorites.length) {
      this.markOffered(user);
      return force ? {favorites: 0} : null;
    }

    const confirmed = await this.confirm({title: 'Import this browser’s data?',
      message: `This browser has ${plural(favorites.length, 'favorite')} saved without an account. Copy them to ${user.email}?`,
      confirmLabel: 'Import', cancelLabel: 'Not now'});
    this.markOffered(user);
    if (!confirmed) return null;

    const api = this.account.api;
    for (const batch of chunks(favorites, FAVORITES_PER_REQUEST)) await api.importLocalData({favorites: batch});
    return {favorites: favorites.length};
  }
}
