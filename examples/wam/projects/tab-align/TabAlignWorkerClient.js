// Generation-guarded client for tab-align-worker.js (TA4).
export class TabAlignWorkerClient {
  constructor({
    workerFactory = () => new Worker(new URL('./tab-align-worker.js?v=20261216', import.meta.url), {type: 'module'}),
    onProgress = () => {},
  } = {}) {
    this.workerFactory = workerFactory;
    this.onProgress = onProgress;
    this.worker = null;
    this.sequence = 0;
    this.pending = null;
  }

  request(action, payload = {}, transfer = []) {
    if (this.pending) this.cancel();
    const worker = this.worker || (this.worker = this.workerFactory());
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending = {resolve, reject};
      worker.onmessage = ({data}) => {
        if (data.id !== id || this.sequence !== id || this.worker !== worker || !this.pending) return;
        if (data.type === 'progress') { this.onProgress(data); return; }
        this.pending = null;
        if (data.type === 'error') reject(new Error(data.message || 'Erreur worker DTW.'));
        else resolve(data.result);
      };
      worker.onerror = (event) => {
        if (this.sequence !== id || this.worker !== worker || !this.pending) return;
        this.pending = null;
        worker.terminate();
        this.worker = null;
        reject(new Error(event.message || 'Le worker DTW a échoué.'));
      };
      try {
        worker.postMessage({id, action, ...payload}, transfer);
      } catch (error) {
        this.pending = null;
        reject(error);
      }
    });
  }

  align(payload, transfer = []) {
    return this.request('align-dtw', payload, transfer);
  }

  realign({lockedAnchor = null, lockedAnchors = null, globalOffsetSec = 0} = {}) {
    return this.request('realign-cached', {lockedAnchor, lockedAnchors, globalOffsetSec});
  }

  cancel() {
    this.worker?.terminate();
    this.worker = null;
    this.sequence++;
    const pending = this.pending;
    this.pending = null;
    pending?.reject(new DOMException('Cancelled', 'AbortError'));
  }

  dispose() {
    this.cancel();
  }
}
