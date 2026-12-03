import {StemOpusCore, stemOpusSupported} from './StemOpus.js';

// Messages: {type:'support'} -> {supported}; {type:'start', frames, sampleRate};
// {type:'chunk', left, right} -> {type:'ack'}; {type:'end'} -> {type:'done', pages}.
// Any failure answers {error}.
let core = null;
onmessage = async ({data}) => {
  try {
    if (data.type === 'support') return postMessage({type: 'support', supported: await stemOpusSupported()});
    if (data.type === 'start') { core?.close(); core = new StemOpusCore({frames: data.frames, sampleRate: data.sampleRate}); return postMessage({type: 'started'}); }
    if (data.type === 'chunk') { await core.push(data.left, data.right); return postMessage({type: 'ack'}); }
    if (data.type === 'end') {
      const pages = await core.finish();
      core = null;
      return postMessage({type: 'done', pages}, pages.map((page) => page.buffer));
    }
    throw Error(`Unknown stem encoder message: ${data.type}`);
  } catch (error) {
    core?.close(); core = null;
    postMessage({error: error?.message ?? String(error)});
  }
};
