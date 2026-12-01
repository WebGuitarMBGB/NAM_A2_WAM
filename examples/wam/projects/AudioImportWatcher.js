// Only running imports are polled: "waiting" for the user's Mac script,
// "fetching" once the script started, then "converting" on the server. Closing the dialog stops polling, not the import;
// reopening discovers it again through the account API.
export const importActive = job => ['waiting','fetching','converting'].includes(job?.state);
// The command the user pastes in the Mac Terminal (web/public/youtube-import.sh).
// Every part comes from Rails (canonical URL, numeric id, alphanumeric token), so
// single quotes are enough; anything else gives no command rather than shell text.
export function youtubeImportCommand(job, origin = globalThis.location?.origin) {
  if (!/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(job?.url ?? '') || !Number.isInteger(job.id) || !/^\w+$/.test(job.uploadToken ?? '') || !/^https?:\/\/[\w.:-]+$/.test(origin ?? '')) return null;
  return `curl -fsSL ${origin}/youtube-import.sh | sh -s -- '${job.url}' '${origin}/api/audio_imports/${job.id}/upload' '${job.uploadToken}'`;
}
export class AudioImportWatcher {
  constructor({api, onChange, schedule=(fn,ms)=>setTimeout(fn,ms), unschedule=id=>clearTimeout(id)}) {
    Object.assign(this,{api,onChange,schedule,unschedule});this.epoch=0;
  }
  stop() { this.epoch++;this.unschedule(this.timer); }
  watch(job) {
    this.stop();const epoch=this.epoch;
    const accept = value => {
      if(epoch!==this.epoch)return;
      this.onChange(value);
      if(importActive(value))this.timer=this.schedule(async()=>{
        try {accept(await this.api.getAudioImport(value.id));}
        catch(error){if(epoch===this.epoch)this.onChange({...value,state:'error',message:`Status unavailable: ${error.message}. Reopen Import audio to reconnect.`});}
      },1000);
    };
    accept(job);
  }
}
