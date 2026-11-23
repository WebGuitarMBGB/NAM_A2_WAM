import {fallbackThumbnail, PLUGIN_CATEGORIES} from './WamPluginRegistry.js';
import {createModal} from './ui/modal.js';

const element=(tag,className,text)=>{const e=document.createElement(tag);if(className)e.className=className;if(text)e.textContent=text;return e;};
const attrs=(e,values)=>{for(const [name,value] of Object.entries(values))e.setAttribute(name,value);return e;};
const icon=(name,size=13)=>attrs(document.createElement('tl-icon'),{name,size});
const CATEGORY_LABELS={amplifier:'Amplifier',cabinet:'Cabinet / speaker'};
const CATEGORY_TABS={amplifier:'Amps',cabinet:'Cabinets'};
const categoryLabel=category=>CATEGORY_LABELS[category]||category.replaceAll('-',' / ');
const kindLabel=entry=>categoryLabel(entry.record?.category||(entry.kind==='nam'?'amplifier':entry.kind==='cabinet'?'cabinet':'effect'));
let editorSequence=0;
export class FxChainView {
  constructor(chain,container,report,options={}) {
    Object.assign(this,{chain,container,report,options});this.openSerial=0;this.activeId=null;
    this.cards=new Map();this.parking=element('div');this.parking.hidden=true;document.body.append(this.parking);
    // One card per lane can be selected; a press anywhere outside this lane's cards (except inside a dialog,
    // e.g. its editor) clears it. Pointer events from tl-module's shadow DOM are retargeted to the card.
    this.selectedId=null;
    document.addEventListener('pointerdown',event=>{
      if(!this.selectedId||event.target.closest?.('dialog'))return;
      const card=event.target.closest?.('.fx-card');if(!card||!this.container.contains(card))this.select(null);
    });
    // The selected card answers Alt + arrows, Delete and Escape wherever the focus is, unless the user is
    // typing in a field or a dialog is open.
    document.addEventListener('keydown',event=>{
      if(!this.selectedId||event.defaultPrevented||document.querySelector('dialog[open]'))return;
      if(event.target.isContentEditable||event.target.closest?.('input,select,textarea'))return;
      this.selectionKey(event,this.selectedId);
    });
    this.dialog=element('dialog','fx-editor tl-modal');
    const bar=element('header','fx-editor-bar tl-modal-header'),titles=element('div','fx-editor-titles');
    this.kicker=element('p','tl-eyebrow');this.title=element('h2','tl-modal-title');this.title.id=`fx-editor-title-${++editorSequence}`;this.dialog.setAttribute('aria-labelledby',this.title.id);
    this.subtitle=element('p','fx-editor-subtitle');titles.append(this.kicker,this.title,this.subtitle);
    const close=attrs(element('tl-icon-button','fx-editor-close'),{icon:'close','aria-label':'Close editor'});
    this.state=attrs(element('tl-badge','fx-editor-state'),{tone:'warning',role:'status'});this.state.hidden=true;
    // Host editor contract, for a GUI shown with host tabs (editorTabs): the bar shows the module picture
    // (its rack card image), the loaded model / IR as title, `editorCredit` (text) in the subtitle and
    // `editorPrimaryAction` ({label, icon, run}, e.g. the model catalogue) as its main button. The GUI
    // hides what the bar already shows (picture, model name, change button) when it has host-tabs.
    this.primaryAction=attrs(element('tl-button','fx-editor-primary'),{variant:'primary','aria-haspopup':'dialog'});this.primaryAction.hidden=true;
    this.primaryAction.onclick=()=>this.gui?.editorPrimaryAction?.run();
    // The bypass badge sits under the title and subtitle, next to what it describes.
    titles.append(this.state);
    // Settings apply live and closing (cross, Escape) keeps them. Once the module differs from its state at
    // opening, the Revert changes icon (undo, with a tooltip) appears left of the main button and brings that state back.
    this.revertButton=attrs(element('tl-icon-button','fx-editor-revert'),{icon:'undo','aria-label':'Revert changes',title:'Revert changes: back to the settings at opening'});this.revertButton.hidden=true;
    this.revertButton.onclick=()=>this.revertActive();
    const actions=element('div','fx-editor-actions');actions.append(this.revertButton,this.primaryAction,close);
    // The module's picture, the same one as its rack card (model photo or plugin thumbnail).
    this.photo=attrs(element('img','fx-editor-photo'),{alt:''});this.photo.hidden=true;
    bar.append(this.photo,titles,actions);this.mount=element('div','fx-editor-mount');this.mount.id=`fx-editor-mount-${editorSequence}`;
    this.tabs=attrs(element('nav','fx-editor-tabs'),{role:'tablist','aria-label':'Editor sections'});this.tabs.hidden=true;
    const body=element('div','fx-editor-body');this.editorSides={input:this.createEditorSide('input'),output:this.createEditorSide('output')};
    body.append(this.editorSides.input.root,this.mount,this.editorSides.output.root);
    // A module of a muted lane is not heard: say so above its GUI, with the lane's unmute (options.laneMuted / unmuteLane).
    this.laneNotice=attrs(element('div','fx-editor-muted'),{role:'status'});this.laneNotice.hidden=true;
    this.laneNoticeText=element('span');this.unmuteLane=attrs(element('tl-button','',''),{size:'sm',icon:'audio'});
    this.unmuteLane.onclick=async()=>{try{await this.options.unmuteLane?.();}catch(error){this.report(error.message,true);}this.syncLaneNotice();};
    this.laneNotice.append(icon('audio',14),this.laneNoticeText,this.unmuteLane);
    this.dialog.append(bar,this.laneNotice,this.tabs,body);document.body.append(this.dialog);
    // The cabinet GUI asks the host to apply AUTO/ON/BYPASS (cancelable event):
    // the chain decides the bypass and sends the new routing status back.
    this.mount.addEventListener('cabinet-routing-mode',event=>{if(event.target!==this.gui)return;event.preventDefault();this.chain.enqueue(()=>this.chain.applyRouting()).catch(error=>this.report(error.message,true));});
    // A click anywhere else in the editor closes the open IN/OUT panel.
    this.dialog.addEventListener('pointerdown',event=>{for(const ui of Object.values(this.editorSides))if(!ui.panel.hidden&&!ui.root.contains(event.target))this.toggleSide(ui,false);});
    // Many bundled GUIs (the Faust pedals) set their parameters straight on their own node, without the
    // wam-automation event the chain listens to: a gesture in the editor counts as a possible change. The
    // presets panel compares the real rack state, so a gesture that changed nothing leaves it clean.
    const gesture=()=>{clearTimeout(this.gestureTimer);this.gestureTimer=setTimeout(()=>this.chain.changed(),150);};
    for(const type of ['pointerup','keyup','wheel','input','change'])this.mount.addEventListener(type,gesture,{passive:true});
    this.mount.addEventListener('editor-tab-change',event=>{if(event.target===this.gui)this.syncTabs();});
    this.mount.addEventListener('request-close-editor',event=>{if(event.target===this.gui&&this.dialog.open){event.stopPropagation();this.close();}});
    close.onclick=()=>this.close();this.dialog.addEventListener('cancel',event=>{event.preventDefault();this.close();});
    this.confirmation=element('dialog','fx-confirm tl-modal');document.body.append(this.confirmation);
    chain.addEventListener('change',()=>{this.render();this.scheduleDirtyCheck();});chain.addEventListener('error',e=>report(e.detail.message,true));
    this.setupGainLabels();this.render();this.animateLevels();this.timer=setInterval(()=>this.refresh().catch(error=>report(error.message,true)),350);
  }
  createThinMeter(label) {
    const meter=element('span','fx-thin-meter');meter.setAttribute('role','meter');
    meter.setAttribute('aria-label',label);meter.setAttribute('aria-valuemin','-60');meter.setAttribute('aria-valuemax','0');
    meter.append(element('span','fx-meter-fill'));return meter;
  }
  updateThinMeter(meter,value,now) {
    meter.style.setProperty('--meter-level',String(value.level));
    meter.setAttribute('aria-valuenow',String(Math.max(-60,Math.min(0,value.db)).toFixed(1)));
    if(value.peak>=1)meter.dataset.clipUntil=String(now+1000);
    const clipping=Number(meter.dataset.clipUntil)>now;
    meter.classList.toggle('is-clipping',clipping);
    meter.title=clipping?'CLIP':`${value.db.toFixed(1)} dBFS`;
    meter.setAttribute('aria-valuetext',meter.title);
  }
  // IN / OUT: a button beside the plugin opens a floating panel with the
  // live level and the gain of this plugin's input or output.
  createEditorSide(side) {
    const name=side==='input'?'Input':'Output',root=element('aside','fx-editor-side fx-editor-'+side);
    const button=attrs(element('tl-icon-button','fx-plugin-gain-toggle'),{icon:'sliders',title:name+' gain','aria-label':name+' gain','aria-expanded':'false'});
    const panel=attrs(element('section','fx-plugin-gain-panel'),{role:'group','aria-label':name+' settings'});panel.hidden=true;
    const head=element('header','fx-gain-panel-head'),heading=element('div');heading.append(element('p','tl-eyebrow','Signal controls'),element('h3','',name));
    const hide=attrs(element('tl-icon-button'),{icon:'close',size:'sm',variant:'ghost','aria-label':`Close ${name.toLowerCase()} settings`});head.append(heading,hide);
    const readout=element('div','fx-gain-readout'),levelText=element('strong','','−∞ dBFS'),meter=this.createThinMeter(name+' level');meter.classList.add('is-horizontal');
    readout.append(element('span','',name+' level'),levelText,meter);
    // Same control as the rack's Input/Output cards: a tl-knob around the range input, value under it.
    const label=element('div','fx-gain-control'),knob=attrs(element('tl-knob','fx-gain'),{label:name+' gain'}),slider=element('input'),value=attrs(element('output'),{slot:'value'}),reset=attrs(element('tl-button','','Reset'),{size:'sm',variant:'ghost'});
    slider.type='range';slider.min='-48';slider.max='12';slider.step='.5';slider.setAttribute('aria-label',name+' gain in dB');knob.append(slider,value);
    label.append(knob);
    const body=element('div','fx-gain-panel-body');body.append(readout,label,reset);panel.append(head,body);
    const set=db=>{try{this.chain.setEntryGain(this.activeId,side,db);this.syncEditorGains();}catch(error){this.report(error.message,true);}};
    slider.oninput=()=>set(slider.value);reset.onclick=()=>set(0);
    const ui={root,button,panel,slider,value,meter,levelText};
    button.onclick=()=>this.toggleSide(ui,panel.hidden);hide.onclick=()=>{this.toggleSide(ui,false);button.focus();};
    panel.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();this.toggleSide(ui,false);button.focus();}};
    root.append(button,element('span','fx-editor-side-label',side==='input'?'IN':'OUT'),panel);
    return ui;
  }
  // Plugins that list their sections (editorTabs) get the host tab bar and
  // hide their own navigation; others keep their GUI as is.
  buildTabs() {
    const gui=this.gui,tabs=gui?.editorTabs;this.tabs.replaceChildren();this.tabs.hidden=!tabs?.length;if(!tabs?.length)return;
    gui.setAttribute('host-tabs','');
    for(const {id,label} of tabs){
      const tab=attrs(element('button','fx-editor-tab',label),{type:'button',role:'tab','aria-controls':this.mount.id});tab.dataset.tab=id;
      tab.onclick=()=>{gui.showEditorTab(id);this.mount.scrollTop=0;};
      tab.onkeydown=event=>{const step={ArrowRight:1,ArrowLeft:-1}[event.key];if(!step)return;event.preventDefault();
        const all=[...this.tabs.children],next=all[(all.indexOf(tab)+step+all.length)%all.length];next.focus();next.click();};
      this.tabs.append(tab);
    }
    this.syncTabs();
  }
  syncPrimaryAction() {
    const action=this.gui?.editorPrimaryAction;this.primaryAction.hidden=!action;if(!action)return;
    this.primaryAction.textContent=action.label;action.icon?this.primaryAction.setAttribute('icon',action.icon):this.primaryAction.removeAttribute('icon');
  }
  syncTabs() {
    const active=this.gui?.activeEditorTab;
    const all=[...this.tabs.children],current=all.find(tab=>tab.dataset.tab===active);
    for(const tab of all){tab.setAttribute('aria-selected',String(tab===current));tab.tabIndex=tab===(current||all[0])?0:-1;}
  }
  toggleSide(ui,open) {
    for(const other of Object.values(this.editorSides))if(other!==ui||!open){other.panel.hidden=true;other.button.setAttribute('aria-expanded','false');other.button.classList.remove('is-active');}
    if(!open)return;ui.panel.hidden=false;ui.button.setAttribute('aria-expanded','true');ui.button.classList.add('is-active');ui.slider.focus();
  }
  syncEditorGains() {
    const entry=this.chain.entries.find(e=>e.id===this.activeId);if(!entry)return;
    for(const side of ['input','output']){const ui=this.editorSides[side],db=entry[side+'Db'];ui.slider.value=String(db);ui.value.textContent=`${db.toFixed(1)} dB`;ui.slider.setAttribute('aria-valuetext',ui.value.textContent);ui.button.title=`${side==='input'?'Input':'Output'} gain: ${ui.value.textContent}`;}
  }
  setupGainLabels() {
    for(const input of document.querySelectorAll('.fx-gain input')){
      const sync=()=>input.setAttribute('aria-valuetext',`${Number(input.value).toFixed(1)} dB`);
      input.addEventListener('input',sync);input.addEventListener('change',sync);sync();
    }
  }
  async confirmRemove(id) {
    const entry=this.chain.find(id);
    if(this.confirmation.open)return;
    // Name it as the card does: the loaded model / IR for amp and cabinet, otherwise the plugin.
    const title=element('h3','',`Remove ${this.describe(entry).name}?`);title.id='fx-remove-title';
    const message=element('p','','This instance and its settings will be removed from the chain.');
    const cancel=element('button','tl-btn','Cancel'),remove=element('button','tl-btn tl-btn-danger','Remove'),actions=element('div','tl-modal-actions');actions.append(cancel,remove);
    this.confirmation.setAttribute('aria-labelledby',title.id);this.confirmation.replaceChildren(title,message,actions);
    const confirmed=await new Promise(resolve=>{
      const finish=value=>{this.confirmation.close();resolve(value);};
      cancel.onclick=()=>finish(false);remove.onclick=()=>finish(true);
      this.confirmation.oncancel=event=>{event.preventDefault();finish(false);};
      this.confirmation.showModal();cancel.focus();
    });
    if(!confirmed)return;
    if(this.activeId===id)this.close();
    try{await this.chain.remove(id);this.container.querySelector('button')?.focus();}catch(error){this.report(error.message,true);}
  }
  animateLevels() {
    const tick=now=>{
      if(!document.hidden&&(!this.lastMeterTime||now-this.lastMeterTime>=33)){
        this.lastMeterTime=now;
        for(const [side,meter] of [['Input',this.chain.inputMeter],['Output',this.chain.outputMeter]]){
          const value=meter.read(),id=`${this.options.meterPrefix||'chain'}${side}`;
          value.channels.forEach((channel,index)=>{
            const bar=document.getElementById(`${id}Meter${'LR'[index]}`),label=document.getElementById(`${id}Level${'LR'[index]}`);if(!bar)return;
            bar.style.setProperty('--meter-level',String(channel.level));bar.setAttribute('aria-valuenow',String(Math.max(-60,Math.min(0,channel.db)).toFixed(1)));
            if(channel.peak>=1)bar.dataset.clipUntil=String(now+1000);
            const clipping=Number(bar.dataset.clipUntil)>now;
            bar.classList.toggle('is-clipping',clipping);
            label.textContent=clipping?'CLIP':channel.db<=-60?'−∞':channel.db.toFixed(1);
          });
          document.getElementById(`${id}MeterL`)?.closest('.fx-endpoint').classList.toggle('has-signal',value.db>-60);
        }
        for(const entry of this.chain.entries){
          const value=entry.meter.read(),out=entry.outputMeter.read(),view=this.cards.get(entry.id),card=view?.card;if(!card)continue;
          this.updateThinMeter(view.inputMeter,value,now);this.updateThinMeter(view.outputMeter,out,now);
          if(this.activeId===entry.id&&this.dialog.open)for(const [ui,level] of [[this.editorSides.input,value],[this.editorSides.output,out]]){if(ui.panel.hidden)continue;this.updateThinMeter(ui.meter,level,now);ui.levelText.textContent=ui.meter.classList.contains('is-clipping')?'CLIP':level.db<=-60?'−∞ dBFS':`${level.db.toFixed(1)} dBFS`;}
          // RMS controls normal colour; a full-scale peak overrides it for one second.
          if(value.peak>=1)card.dataset.clipUntil=String(now+1000);
          const clipping=Number(card.dataset.clipUntil)>now;
          const warmth=Math.max(0,Math.min(1,(value.db+30)/24));
          card.style.setProperty('--halo-color',clipping?'#ff3535':`hsl(${140-108*warmth} 95% 62%)`);
          card.style.setProperty('--halo',clipping?1:Math.pow(value.level,.65));
        }
      }
      this.animation=requestAnimationFrame(tick);
    };this.animation=requestAnimationFrame(tick);
  }
  dropTarget(target,beforeId) { target.dataset.beforeId=beforeId||''; }
  select(id) {
    this.selectedId=id;
    for(const [cardId,view] of this.cards){
      view.card.classList.toggle('is-selected',cardId===id);
      if(cardId===id)view.photo.setAttribute('aria-current','true');else view.photo.removeAttribute('aria-current');
    }
  }
  // Keyboard actions on one card: Alt + Left/Right moves it, Delete/Backspace asks to remove it, Escape
  // clears the selection. Returns true when the key was handled.
  selectionKey(event,id) {
    if(event.key==='Escape'&&this.selectedId===id){event.preventDefault();this.select(null);return true;}
    if((event.key==='Delete'||event.key==='Backspace')&&!event.altKey&&!event.metaKey&&!event.ctrlKey){
      event.preventDefault();this.select(id);this.confirmRemove(id).catch(error=>this.report(error.message,true));return true;}
    if(!event.altKey||!['ArrowLeft','ArrowRight'].includes(event.key))return false;
    event.preventDefault();this.select(id);
    const entries=this.chain.entries,entry=entries.find(e=>e.id===id),index=entries.indexOf(entry),left=event.key==='ArrowLeft';
    if(!entry||(left?index===0:index===entries.length-1))return true;
    this.chain.move(id,left?entries[index-1].id:entries[index+2]?.id||null)
      .then(()=>this.cards.get(id)?.photo.focus(),error=>this.report(error.message,true));
    return true;
  }
  async toggle(id) {try{const e=this.chain.find(id);await this.chain.setBypass(id,!e.bypass);}catch(e){this.report(e.message,true);} }
  render() {
    const ids=this.chain.entries.map(e=>e.id+':'+(e.plugin?.instanceId||e.record?.entryUrl||'')).join('|');
    if(ids!==this.layout){
      this.layout=ids;this.container.replaceChildren();this.cards.clear();
      const add=before=>{const button=element('button','fx-add');button.append(icon('plus'));button.setAttribute('aria-label',before?'Insert effect before '+(before.record?.name||before.kind):'Insert effect at end');button.onclick=()=>this.showMenu(before?.id||null,button);this.dropTarget(button,before?.id||null);const slot=element('span','fx-slot');slot.append(element('i','fx-wire'),button);slot.dataset.index=String(before?this.chain.entries.indexOf(before):this.chain.entries.length);
        if(this.options.onRoute){const route=element('button','fx-route-action','↳');route.title='Route to B here';route.setAttribute('aria-label','Route to B at this position');route.onclick=()=>this.options.onRoute(Number(slot.dataset.index),route);slot.append(route);
          let hideTimer;
          const showRoute=()=>{clearTimeout(hideTimer);slot.classList.add('route-visible');};
          const delayHide=()=>{clearTimeout(hideTimer);hideTimer=setTimeout(()=>{if(!slot.matches(':hover,:focus-within'))slot.classList.remove('route-visible');},700);};
          slot.addEventListener('pointerenter',showRoute);slot.addEventListener('pointerleave',delayHide);
          slot.addEventListener('focusin',showRoute);slot.addEventListener('focusout',delayHide);}
        this.container.append(slot);};
      for(const entry of this.chain.entries){
        add(entry);const card=attrs(element('tl-module','fx-card'),{kicker:kindLabel(entry),heading:entry.record?.name||entry.kind});
        card.addEventListener('module-toggle',()=>this.toggle(entry.id));card.addEventListener('module-remove',()=>this.confirmRemove(entry.id));
        const photo=element('button','fx-photo'),image=element('img');const inputMeter=this.createThinMeter('Plugin input level'),outputMeter=this.createThinMeter('Plugin output level');inputMeter.classList.add('fx-card-input-meter');outputMeter.classList.add('fx-card-output-meter');photo.append(inputMeter,image,outputMeter);image.draggable=false;
        if(entry.kind==='nam'||entry.kind==='cabinet'){image.crossOrigin='anonymous';image.referrerPolicy='no-referrer';}
        card.addEventListener('module-edit',()=>this.open(entry.id,photo));
        // A click only selects (so a card can be grabbed or targeted safely); double-click or Enter edits,
        // like the header's edit button.
        photo.onclick=()=>{if(!this.suppressClick)this.select(entry.id);};
        photo.ondblclick=()=>{if(!this.suppressClick)this.open(entry.id,photo);};
        let pointer=null,drop=null,crossLane=false;
        const clearDrag=()=>{card.classList.remove('is-dragging');drop?.classList.remove('fx-drop-target');pointer=null;drop=null;};
        photo.addEventListener('pointerdown',event=>{
          if(event.button!==0)return;this.select(entry.id);pointer={id:event.pointerId,x:event.clientX,y:event.clientY,moving:false};
          photo.setPointerCapture(event.pointerId);
        });
        photo.addEventListener('pointermove',event=>{
          if(!pointer)return;
          if(!pointer.moving&&Math.hypot(event.clientX-pointer.x,event.clientY-pointer.y)<6)return;
          pointer.moving=true;this.suppressClick=true;card.classList.add('is-dragging');
          drop?.classList.remove('fx-drop-target');
          drop=document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-before-id]');
          crossLane=Boolean(drop&&!this.container.contains(drop));
          if(!this.container.contains(drop))drop=null;drop?.classList.add('fx-drop-target');
          const scroller=this.container.closest('.fx-scroll')||this.container,bounds=scroller.getBoundingClientRect();
          if(event.clientX<bounds.left+45)scroller.scrollLeft-=20;
          if(event.clientX>bounds.right-45)scroller.scrollLeft+=20;
        });
        photo.addEventListener('pointerup',async()=>{
          const target=pointer?.moving&&drop?drop.dataset.beforeId:null,moving=pointer?.moving,swap=drop?.classList.contains('fx-card');
          clearDrag();
          if(moving)setTimeout(()=>{this.suppressClick=false;},0);
          if(moving&&crossLane)this.report('Moving effects between chains is not supported yet.',true);
          if(target===null)return;
          try{await (swap?this.chain.swap(entry.id,target):this.chain.move(entry.id,target||null));this.cards.get(entry.id)?.photo.focus();}catch(error){this.report(error.message,true);}
        });
        photo.addEventListener('pointercancel',()=>{clearDrag();this.suppressClick=false;});
        // A focused card acts on itself even when another one is selected (keyboard users tab to it).
        photo.addEventListener('keydown',event=>{
          if(event.key==='Enter'&&!event.altKey){event.preventDefault();this.select(entry.id);this.open(entry.id,photo);return;}
          if(this.selectionKey(event,entry.id))event.stopPropagation();
        });
        this.dropTarget(card,entry.id);
        card.append(photo);const captures=entry.plugin?.getCaptureChoices?this.createCaptureSelector(entry):null;if(captures)card.append(captures.root);this.container.append(card);this.cards.set(entry.id,{card,image,photo,inputMeter,outputMeter,captures});
      }add(null);
      // Rebuilt cards keep the selection; a removed effect drops it.
      this.select(this.cards.has(this.selectedId)?this.selectedId:null);
      const output=element('span','fx-output-link');
      output.setAttribute('aria-hidden','true');output.append(element('i','fx-wire'));this.container.append(output);
    }
    this.options.onLayout?.();
    this.refresh().catch(error=>this.report(error.message,true));
  }
  async refresh() {
    if(this.refreshing)return;this.refreshing=true;
    try { for(const e of this.chain.entries){
      const card=this.cards.get(e.id);if(!card)continue;
      let {name,image}=this.describe(e);
      if(e.plugin&&e.kind!=='effect'){const params=await e.plugin.audioNode.getParameterValues(false,'bypass');e.bypass=Number(params.bypass?.value)>=.5;}
      // NAM/Cabinet resolve Factory pictures from their manifest (saved URLs can be stale).
      if(e.plugin?.resolveImageUrl)image=await e.plugin.resolveImageUrl().catch(()=>image)||image;
      const fallback=fallbackThumbnail({id:e.id,name});
      const candidates=[...new Set([image,e.record?.thumbnailUrl,fallback].filter(Boolean))];
      const sources=JSON.stringify(candidates);
      // Try the plugin thumbnail when the model has no photo or its photo fails.
      if(card.image.dataset.source!==sources){
        card.image.dataset.source=sources;
        let index=0;
        card.image.onerror=()=>{
          index+=1;
          if(index===candidates.length-1)card.image.onerror=null;
          card.image.src=candidates[index];
        };
        if(candidates.length===1)card.image.onerror=null;
        card.image.src=candidates[0];
      }
      card.image.alt=name;card.photo.title=e.error?`${name}: ${e.error}`:name;card.photo.setAttribute('aria-label',`${name} — Enter to edit`);
      card.card.setAttribute('heading',name);
      if(card.captures)await this.refreshCaptureSelector(e,card.captures);
      card.card.classList.toggle('is-bypassed',e.bypass||!e.plugin);card.card.active=!e.bypass&&!!e.plugin;if(e.routingStatus)card.photo.title+=` · ${e.routingStatus}`;
    } this.syncEditorGains();this.syncEditorHeader(); } finally {this.refreshing=false;}
  }
  // The loaded model or IR names the card; plain effects keep their plugin name.
  describe(e) {
    if(e.plugin&&e.kind==='nam'){const m=e.plugin.audioNode.getModelSnapshot();return {name:m?.provenance?.title||m?.name||'NeuralWAMp',image:m?.provenance?.imageUrl};}
    if(e.plugin&&e.kind==='cabinet'){const ir=e.plugin.audioNode.getIrSnapshot();return {name:ir?.metadata?.title||ir?.name||'Cabinet',image:ir?.metadata?.imageUrl};}
    return {name:e.record?.name||e.kind,image:e.record?.thumbnailUrl};
  }
  // Amp and cabinet: the loaded model / IR is the title, as on the card; the
  // plugin moves to the subtitle (a long title is ellipsised).
  syncEditorHeader() {
    const e=this.activeId&&this.chain.find(this.activeId);if(!e||!this.dialog.open)return;
    const plugin=e.record?.name||(e.kind==='nam'?'NeuralWAMp':'NeuralWAMp Cabinet'),{name}=this.describe(e);
    const credit=e.plugin&&e.gui&&this.gui===e.gui?this.gui.editorCredit:'';
    const [title,subtitle]=e.kind==='nam'&&e.plugin?[name,`${plugin} · ${credit||'Active model'}`]:e.kind==='cabinet'&&e.plugin?[name,`${plugin} · ${credit||'Active impulse response'}`]:[plugin,credit||''];
    if(this.title.textContent!==title)this.title.textContent=title;if(this.subtitle.textContent!==subtitle)this.subtitle.textContent=subtitle;
    this.subtitle.hidden=!subtitle;this.syncEditorPhoto(e,title);this.syncEditorState(e);this.syncLaneNotice();
  }
  syncLaneNotice() {
    const muted=Boolean(this.dialog.open&&this.options.laneMuted?.()),lane=this.options.secondary?'B':'A';
    this.laneNotice.hidden=!muted;if(!muted)return;
    const text=`Chain ${lane} is muted: changes to this module won't be heard.`,label=`Unmute chain ${lane}`;
    if(this.laneNoticeText.textContent!==text)this.laneNoticeText.textContent=text;if(this.unmuteLane.textContent!==label)this.unmuteLane.textContent=label;
  }
  syncEditorPhoto(e,title) {
    const image=this.cards.get(e.id)?.image,src=image?.currentSrc||image?.getAttribute?.('src')||'';
    if(this.photo.getAttribute('src')!==src){if(src)this.photo.setAttribute('src',src);else this.photo.removeAttribute('src');}
    this.photo.hidden=!src;this.photo.title=title;
  }
  // Bypass is shown once, under the title and subtitle: why the module is silent
  // (AUTO routing or a manual bypass), without colouring the editor content.
  syncEditorState(e) {
    let label='',title='';
    if(e.plugin&&e.bypass&&e.kind==='cabinet'){
      const auto=e.plugin.audioNode.routingMode==='auto',reason=(e.routingStatus||'').split(' — ')[1];
      label=auto?'Auto-bypassed':'Bypassed';
      title=auto?`AUTO routing: the amp model already includes a cabinet${reason?` (${reason})`:''}`:'Cabinet bypassed manually';
    }else if(e.plugin&&e.bypass)title=`${e.kind==='nam'?'Amp':'Module'} bypassed: the signal passes through unprocessed`,label='Bypassed';
    if(this.state.textContent!==label)this.state.textContent=label;if(this.state.title!==title)this.state.title=title;this.state.hidden=!label;
  }
  createCaptureSelector(entry) {
    const root=element('div','fx-capture-selector'),previous=element('button','','‹'),select=element('select'),next=element('button','','›'),skin=attrs(element('tl-select'),{size:'sm'});skin.append(select);
    previous.type=next.type='button';previous.setAttribute('aria-label','Previous amp capture');next.setAttribute('aria-label','Next amp capture');select.setAttribute('aria-label','Amp capture');
    root.append(previous,skin,next);const ui={root,previous,select,next,items:[],index:-1,busy:false};
    const choose=async index=>{const item=ui.items[index];if(ui.busy||!item)return;ui.busy=true;previous.disabled=next.disabled=select.disabled=true;
      try{await entry.plugin.selectCapture(item.id);}catch(error){this.report(error.message,true);}finally{ui.busy=false;await this.refreshCaptureSelector(entry,ui);}};
    select.onchange=()=>choose(select.selectedIndex);previous.onclick=()=>choose(ui.index-1);next.onclick=()=>choose(ui.index+1);return ui;
  }
  async refreshCaptureSelector(entry,ui) {
    if(ui.busy)return;
    const choices=await entry.plugin.getCaptureChoices();
    const key=JSON.stringify(choices.items);
    if(ui.key!==key){ui.key=key;ui.select.replaceChildren(...choices.items.map(item=>{const option=element('option','',item.name);option.value=item.id;return option;}));}
    ui.items=choices.items;ui.index=choices.index;ui.select.selectedIndex=choices.index;
    ui.select.title=choices.items[choices.index]?.name||'No capture loaded';
    ui.select.disabled=!!choices.busy||choices.items.length<2;
    ui.previous.disabled=!!choices.busy||choices.index<=0;ui.next.disabled=!!choices.busy||choices.index<0||choices.index>=choices.items.length-1;
  }
  // Editor changes compared with the module's state at opening. Large payloads (model text, IR samples)
  // are summarised so the comparison stays cheap; a model change still changes its summary.
  static settingsKey(snapshot) {
    return JSON.stringify(snapshot,(key,value)=>{
      if(ArrayBuffer.isView(value))return `[${value.length}:${value[0]}:${value[value.length>>1]}:${value[value.length-1]}]`;
      if(typeof value==='string'&&value.length>512)return `${value.length}:${value.slice(0,128)}:${value.slice(-128)}`;
      return value;
    });
  }
  scheduleDirtyCheck() {
    if(!this.dialog.open||!this.snapshot)return;
    clearTimeout(this.dirtyTimer);this.dirtyTimer=setTimeout(()=>this.checkDirty().catch(error=>this.report(error.message,true)),200);
  }
  async checkDirty() {
    const serial=this.openSerial,id=this.activeId,snapshot=this.snapshot;if(!snapshot||!id)return;
    const current=await this.chain.captureEntry(id);if(serial!==this.openSerial||!current)return;
    this.revertButton.hidden=FxChainView.settingsKey(current)===snapshot.key;
  }
  async revertActive() {
    const id=this.activeId,snapshot=this.snapshot;if(!id||!snapshot||this.reverting)return;
    this.reverting=true;
    try{await this.chain.restoreEntry(id,snapshot.value);this.syncEditorGains();await this.refresh();await this.checkDirty();}
    catch(error){this.report(error.message,true);}finally{this.reverting=false;}
  }
  close() {
    this.openSerial++;this.activeId=null;this.snapshot=null;clearTimeout(this.dirtyTimer);this.revertButton.hidden=true;
    for(const gui of [...this.mount.children]){gui.setEditorVisible?.(false);this.parking.append(gui);}
    this.dialog.close();this.returnFocus?.focus();
  }
  async open(id,trigger) {
    this.options.onOpen?.();
    if(this.dialog.open)this.close();const serial=++this.openSerial;this.activeId=id;this.returnFocus=trigger;
    const e=this.chain.find(id);this.kicker.textContent=`Chain ${this.options.secondary?'B':'A'} · ${kindLabel(e)}`;
    this.toggleSide(null,false);this.gui=null;this.tabs.hidden=true;this.tabs.replaceChildren();this.primaryAction.hidden=true;this.photo.hidden=true;this.photo.removeAttribute('src');
    this.snapshot=null;this.revertButton.hidden=true;
    this.chain.captureEntry(id).then(value=>{if(serial===this.openSerial&&value)this.snapshot={value,key:FxChainView.settingsKey(value)};}).catch(error=>this.report(error.message,true));
    // Amp and cabinet editors fill the large frame (WAM amp sims too: their GUIs are fluid and would
    // collapse in a fit-content frame); a pedal GUI sizes the editor to itself.
    const large=e.kind==='nam'||e.kind==='cabinet'||['amplifier','cabinet'].includes(e.record?.category);
    this.dialog.classList.toggle('is-compact',!large);
    this.syncEditorGains();this.dialog.showModal();this.syncEditorHeader();this.mount.textContent='Loading editor…';
    try {
      const gui=await this.chain.getGui(id);
      if(serial!==this.openSerial){if(!gui.isConnected)this.parking.append(gui);return;}
      this.gui=gui;this.mount.replaceChildren(gui);gui.setEditorVisible?.(true);this.buildTabs();this.syncPrimaryAction();
      if(e.kind==='cabinet')gui.setRoutingStatus(e.plugin.audioNode.routingMode,e.routingStatus||'');
      await this.refresh();
    }catch(error){if(serial===this.openSerial)this.mount.textContent=`Editor unavailable: ${error.message}`;this.report(error.message,true);}
  }
  showMenu(beforeId,trigger) {
    if(this.menu?.open)return this.menu;
    const index=beforeId?this.chain.entries.indexOf(this.chain.find(beforeId)):this.chain.entries.length,lane=this.options.secondary?'B':'A';
    const {dialog,body}=createModal({title:'Insert a WAM',eyebrow:`Chain ${lane} · Position ${index+1}`,className:'fx-menu',wide:true});
    this.menu=dialog;let busy=false;
    dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    const intro=element('div','fx-menu-intro'),copy=element('div'),count=element('span','fx-menu-count'),status=element('p','fx-menu-status');status.setAttribute('aria-live','polite');
    copy.append(element('strong','','Choose an audio module'),element('span','','The module will be inserted exactly at the selected connector.'));
    intro.append(copy,count);body.append(intro,status);
    let side=null;
    if(this.chain.junction?.index===index){
      side=element('select');side.append(new Option('After split — A only','after'),new Option('Before split — A + B','before'));
      const label=element('label','fx-menu-side'),skin=attrs(element('tl-select'),{size:'sm'});skin.append(side);label.append(element('span','','Position relative to split'),skin);body.append(label);
    }
    // Category filter: "All" by default, one segment per non-empty category (with its module count).
    const filter=attrs(element('tl-segmented'),{size:'sm','aria-label':'Module category'}),filterBar=element('div','fx-menu-filter');
    filter.append(new Option('All','all'));filterBar.append(filter);body.append(filterBar);
    const catalog=element('div','fx-menu-catalog');body.append(catalog);
    const categories=['amplifier','cabinet',...PLUGIN_CATEGORIES.filter(c=>!['amplifier','cabinet'].includes(c))];let total=0;
    for(const category of categories){
      const records=this.chain.registry.records.filter(r=>r.category===category&&r.role!=='tuner'&&!r.isInstrument);
      if(!records.length)continue;total+=records.length;
      const tab=new Option(CATEGORY_TABS[category]||categoryLabel(category).replace(/\b\w/g,c=>c.toUpperCase()),category);tab.dataset.count=String(records.length);filter.append(tab);
      const section=element('section','fx-menu-category'),header=element('header'),heading=element('div');section.dataset.category=category;
      heading.append(icon(category==='cabinet'?'device':'audio',15),element('h3','',category==='amplifier'?'Amplifiers':category==='cabinet'?'Cabinets / Speakers':categoryLabel(category)));
      header.append(heading,element('span','fx-menu-count',String(records.length)));
      const group=element('div','fx-menu-group');section.append(header,group);catalog.append(section);
      for(const record of records){
        const item=element('article','fx-menu-entry'),preview=element('div','fx-menu-item'),image=element('img'),button=element('button','fx-menu-insert');
        image.src=record.thumbnailUrl||fallbackThumbnail(record);image.alt='';image.onerror=()=>{image.onerror=null;image.src=fallbackThumbnail(record);};
        preview.title='Double-click to insert';
        preview.append(image,element('strong','',record.name));
        button.append(icon('plus',12),'Insert module');button.setAttribute('aria-label',`Insert ${record.name}`);
        const uri=element('button','fx-copy-uri');uri.append(icon('copy',11),element('span','',record.entryUrl));uri.title=`Copy ${record.entryUrl}`;uri.setAttribute('aria-label',`Copy WAM URI for ${record.name}`);
        uri.onclick=async()=>{try{await navigator.clipboard.writeText(record.entryUrl);status.textContent=`WAM URI copied: ${record.entryUrl}`;}catch{status.textContent=`Copy this WAM URI: ${record.entryUrl}`;}};
        item.append(preview,uri,button);group.append(item);
        const activate=async()=>{
          if(busy||!dialog.open)return;busy=true;
          dialog.querySelectorAll('button,tl-icon-button').forEach(b=>b.disabled=true);status.textContent=`Loading ${record.name}…`;
          try{
            await this.chain.insert(record,beforeId,side?.value||'after');dialog.close();this.container.querySelector('button')?.focus();
          }
          catch(error){status.textContent=error.message;this.report(error.message,true);}
          finally{busy=false;dialog.querySelectorAll('button,tl-icon-button').forEach(b=>b.disabled=false);}
        };
        button.onclick=activate;
        item.ondblclick=event=>{if(!event.target.closest('button,a,tl-button,tl-icon-button'))return activate();};
      }
    }
    count.textContent=`${total} modules available`;
    filter.addEventListener('change',()=>{
      const value=filter.value;catalog.classList.toggle('is-filtered',value!=='all');
      for(const section of catalog.querySelectorAll('section'))section.hidden=value!=='all'&&section.dataset.category!==value;
    });
    dialog.addEventListener('close',()=>{if(this.menu===dialog)this.menu=null;if(document.activeElement===document.body&&trigger?.isConnected)trigger.focus();});
    dialog.showModal();return dialog;
  }
}
