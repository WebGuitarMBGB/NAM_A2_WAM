import {FxChainView} from './FxChainView.js';
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
export class FxRackView {
  constructor(rack,report){
    Object.assign(this,{rack,report});this.root=document.querySelector('.fx-rack');this.root.setAttribute('aria-label','Processing chains');
    const input=this.root.querySelector('[aria-label="Chain A input"]'),output=this.root.querySelector('[aria-label="Chain A output"]'),strip=document.querySelector('#fxChain');
    this.toggle=el('tl-segmented');this.toggle.id='toggleChains';this.toggle.setAttribute('aria-label','Chains');this.toggle.setAttribute('aria-controls','fxChainB');this.toggle.append(new Option('1 Chain','1'),new Option('2 Chains','2'));
    // 1 Chain / 2 Chains sits in the preset header; devices and live input in the sidebar.
    const slot=document.getElementById('chainToggleSlot');if(slot)this.toggle.setAttribute('size','sm'); // compact rack dock header
    // Without the dock header, the toggle gets its own row above the chains.
    if(slot)slot.append(this.toggle);else{const header=el('div','fx-rack-controls');header.append(this.toggle);this.root.before(header);}
    this.left=el('div','fx-endpoints');this.right=el('div','fx-endpoints');
    const cell=panel=>{const c=el('div','fx-endpoint-cell');c.append(panel);return c;};this.left.append(cell(input));this.right.append(cell(output));
    this.scroller=el('div','fx-scroll');this.track=el('div','fx-track');this.scroller.append(this.track);this.track.append(strip);
    this.gutter=el('div','fx-route-gutter');this.track.append(this.gutter);
    this.bStrip=el('section','fx-chain');this.bStrip.id='fxChainB';this.bStrip.setAttribute('aria-label','Chain B effects — click to select, double-click or Enter to edit, drag or Alt + arrow keys to move, Delete to remove');this.track.append(this.bStrip);
    this.svg=document.createElementNS('http://www.w3.org/2000/svg','svg');this.svg.classList.add('fx-route-cable');this.svg.setAttribute('aria-hidden','true');this.track.append(this.svg);
    this.routeLabel=el('button','fx-route-label');this.gutter.append(this.routeLabel);
    this.routeLabel.onclick=()=>this.routeMenu(this.rack.route?.index||0,this.routeLabel,true);
    this.root.replaceChildren(this.left,this.scroller,this.right);
    // A muted lane says so on its input and output, where the eye starts and ends; render() shows it.
    for(const panel of [input,output])panel.querySelector('.fx-endpoint-titles small').append(Object.assign(el('span','fx-endpoint-muted','Muted'),{hidden:true}));
    this.inputB=input.cloneNode(true);this.outputB=output.cloneNode(true);
    const rename=(panel,side)=>{
      panel.setAttribute('aria-label',`Chain B ${side.toLowerCase()}`);panel.querySelector('.fx-endpoint-titles strong').textContent=`${side} B`;
      for(const node of panel.querySelectorAll('[id]')){
        const old=node.id;node.id=old==='inputChannelRow'?'inputChannelRowB':old==='inputChannel'?'inputChannelB':old.startsWith('sourceTrim')?old.replace('sourceTrim','sourceTrimB'):old.replace('chain','chainB');
        if(node.hasAttribute('aria-label'))node.setAttribute('aria-label',`Chain B ${node.getAttribute('aria-label')}`);
      }
    };rename(this.inputB,'Input');rename(this.outputB,'Output');
    this.bLeft=cell(this.inputB);this.bRight=cell(this.outputB);this.left.append(this.bLeft);this.right.append(this.bRight);
    // Mute · Off/On, as in the mock-up; render() sets the state word.
    const mute=panel=>{const b=el('tl-button','fx-lane-enable');b.setAttribute('size','sm');b.setAttribute('icon','audio');b.append(el('span','','Mute'),el('strong'));panel.querySelector('.fx-endpoint-actions').append(b);return b;};
    this.muteA=mute(output);this.enableB=mute(this.outputB);
    this.dialog=el('dialog','fx-confirm fx-routing-dialog tl-modal');document.body.append(this.dialog);
    this.strip=strip;this.inputA=input;this.aView=new FxChainView(rack.a,strip,report,{laneMuted:()=>rack.mutedA,unmuteLane:()=>rack.setMutedA(false),onRoute:(index,button)=>this.routeMenu(index,button),onLayout:()=>this.scheduleLayout(),onOpen:()=>this.bView?.close()});
    this.toggle.onchange=async()=>{
      this.toggle.disabled=true;
      try{await this.act(()=>rack.setVisible(this.toggle.value==='2'));}finally{this.toggle.disabled=false;this.renderChainToggle();}
    };
    this.enableB.onclick=()=>this.act(()=>rack.setEnabledB(!rack.enabledB));
    this.muteA.onclick=()=>this.act(()=>rack.setMutedA(!rack.mutedA));
    for(const [lane,id] of [['a','chainOutputPan'],['b','chainBOutputPan']]){
      const input=document.getElementById(id);input.setAttribute('aria-label',`Chain ${lane.toUpperCase()} pan`);
      input.oninput=()=>rack.setPan(lane,input.value);
      input.closest('tl-slider').ondblclick=()=>rack.setPan(lane,0);
      input.onkeydown=event=>{if(event.key==='Home'){event.preventDefault();rack.setPan(lane,0);}};
    }
    this.inputB.querySelector('#inputChannelB').onchange=event=>this.act(()=>rack.setChannelB(Number(event.target.value)));
    this.inputB.querySelector('#sourceTrimB').oninput=event=>rack.setInputDbB(Number(event.target.value));
    this.inputB.querySelector('#chainBInputReset').onclick=()=>rack.setInputDbB(0);
    this.outputB.querySelector('#chainBOutputGain').oninput=event=>{rack.b.setOutputDb(Number(event.target.value));rack.changed();};
    this.outputB.querySelector('#chainBOutputReset').onclick=()=>{rack.b.setOutputDb(0);rack.changed();};
    rack.addEventListener('change',()=>this.render());rack.addEventListener('error',event=>report(event.detail.message,true));
    this.resize=new ResizeObserver(()=>this.scheduleLayout());this.resize.observe(this.root);this.scroller.addEventListener('scroll',()=>this.positionLabel());
    this.render();
  }
  async act(operation){try{await operation();}catch(error){this.report(error.message,true);}}
  renderChainToggle(){
    this.toggle.value=this.rack.visible?'2':'1';
  }
  render(){
    const r=this.rack;
    if(!this.toggle.disabled)this.renderChainToggle();
    if(r.b&&!this.bView)this.bView=new FxChainView(r.b,this.bStrip,this.report,{laneMuted:()=>!r.enabledB,unmuteLane:()=>r.setEnabledB(true),secondary:true,meterPrefix:'chainB',onLayout:()=>this.scheduleLayout(),onOpen:()=>this.aView.close()});
    this.bLeft.hidden=this.bRight.hidden=this.bStrip.hidden=this.gutter.hidden=!r.activeB;
    this.inputB.style.visibility=r.route?'hidden':'visible';
    this.root.classList.toggle('has-chain-b',r.activeB);
    this.syncMuted();
    const selector=this.inputB.querySelector('#inputChannelB'),aOptions=document.querySelector('#inputChannel').options;
    const options=[...aOptions].filter(o=>/^\d+$/.test(o.value));
    const signature=options.map(o=>o.value+o.textContent).join('|');
    if(signature!==this.channelSignature){this.channelSignature=signature;selector.replaceChildren(new Option('Select input','-1'),...options.map(o=>new Option(o.textContent,o.value)));}
    selector.value=options.some(o=>Number(o.value)===r.channelB)?String(r.channelB):'-1';
    selector.title=r.channelB===r.source.liveInput?.channelIndex?'Shared physical input with A':'Chain B physical input';
    selector.disabled=r.source.mode==='file';this.inputB.querySelector('#inputChannelRowB').hidden=false;
    for(const [id,db] of [['sourceTrimB',r.inputDbB],['chainBOutputGain',r.b?.outputDb||0]]){
      const node=document.getElementById(id);node.value=db;node.setAttribute('aria-valuetext',`${db.toFixed(1)} dB`);document.getElementById(id+'Value').textContent=`${db.toFixed(1)} dB`;
    }
    document.querySelector('#chainOutputGain').value=r.a.outputDb;document.querySelector('#chainOutputGainValue').textContent=`${r.a.outputDb.toFixed(1)} dB`;
    for(const [id,pan] of [['chainOutputPan',r.panA],['chainBOutputPan',r.panB]]){
      const input=document.getElementById(id),text=pan===0?'C':`${Math.round(Math.abs(pan)*100)}${pan<0?'L':'R'}`;
      input.value=pan;input.setAttribute('aria-valuetext',pan===0?'Center':`${Math.round(Math.abs(pan)*100)}% ${pan<0?'left':'right'}`);document.getElementById(id+'Value').textContent=text;
    }
    this.scheduleLayout();
  }
  // A muted lane is silent whatever its modules do: its Mute button, a dimmed strip, tagged endpoints and the open editor say so.
  syncMuted(){
    const r=this.rack,lanes=[[this.muteA,r.mutedA,'A',this.strip,this.inputA],[this.enableB,!r.enabledB,'B',this.bStrip,this.inputB]];
    for(const [button,muted,lane,strip,input] of lanes){
      button.querySelector('strong').textContent=muted?'On':'Off';button.setAttribute('aria-label',`Mute chain ${lane}`);button.setAttribute('aria-pressed',String(muted));
      strip.classList.toggle('is-muted',muted);
      for(const panel of [input,button.closest('.fx-endpoint')]){
        panel.classList.toggle('is-muted',muted);const tag=panel.querySelector('.fx-endpoint-muted');tag.hidden=!muted;tag.title=`Chain ${lane} is muted: its modules are not heard`;
      }
    }
    this.aView.syncLaneNotice();this.bView?.syncLaneNotice();
  }
  scheduleLayout(){if(this.layoutQueued)return;this.layoutQueued=true;requestAnimationFrame(()=>{this.layoutQueued=false;this.layout();});}
  layout(){
    const route=this.preview||this.rack.route;
    const slots=this.aView.container.querySelectorAll('.fx-slot');
    for(const slot of slots){
      const button=slot.querySelector('.fx-route-action');if(!button)continue;
      const index=Number(slot.dataset.index);
      button.hidden=this.rack.activeB&&(index===this.rack.route?.index||index===this.preview?.index);
      if(button.hidden&&document.activeElement===button)slot.querySelector('.fx-add')?.focus();
    }
    this.inputB.style.visibility=route?'hidden':'visible';
    this.bStrip.style.paddingLeft='12px';this.bStrip.classList.toggle('is-routed',Boolean(route&&this.rack.activeB));this.svg.replaceChildren();this.routeLabel.hidden=!route||!this.rack.activeB;
    if(!route||!this.rack.activeB)return;
    const slot=slots[route.index];if(!slot)return;
    const offset=slot.offsetLeft-slots[0].offsetLeft;this.bStrip.style.paddingLeft=`${12+offset}px`;
    const x=slot.offsetLeft+slot.offsetWidth/2,y1=slot.offsetTop+slot.offsetHeight/2,y2=this.bStrip.offsetTop+this.bStrip.querySelector('.fx-slot').offsetTop+13;
    this.svg.setAttribute('width',String(this.track.scrollWidth));this.svg.setAttribute('height',String(this.track.scrollHeight));
    const path=document.createElementNS(this.svg.namespaceURI,'path');path.setAttribute('d',`M${x} ${y1+14} V${y2-20} l-5 -7 m5 7 l5 -7`);path.setAttribute('class',this.preview?'is-preview':'');this.svg.append(path);
    const previous=this.rack.a.entries[route.index-1];this.routeLabel.textContent=`A → B · ${previous?'after '+(previous.record?.name||previous.kind):'before first effect'} · ${this.preview?'Preview':'Edit'}`;
    this.labelAnchor=x;this.positionLabel();
  }
  positionLabel(){if(this.routeLabel.hidden)return;const min=this.scroller.scrollLeft+8,max=min+this.scroller.clientWidth-this.routeLabel.offsetWidth-16;this.routeLabel.style.left=`${Math.max(min,Math.min(this.labelAnchor||0,max))}px`;}
  routeMenu(index,trigger,existing=false){
    if(!this.rack.activeB){this.report('Click 1 / 2 chains to show B first.');return;}
    const order=this.rack.a.entries.map(e=>e.id).join('|');
    this.preview={index};this.layout();this.dialog.replaceChildren();
    const title=el('h3','',existing?'A → B route':this.rack.route?'Replace A → B route':'Split A → B');
    const text=el('p','','A continues normally. B starts here; its physical input is disconnected. Existing B effects shift right.');
    const cancel=el('button','tl-btn','Cancel'),connect=el('button','tl-btn tl-btn-primary',existing?'Keep route':'Connect'),actions=el('div','tl-modal-actions');
    const close=()=>{this.preview=null;this.dialog.close();this.layout();trigger?.focus();};
    cancel.onclick=close;this.dialog.oncancel=event=>{event.preventDefault();close();};
    connect.onclick=()=>{close();if(!existing){if(this.rack.a.entries.map(e=>e.id).join('|')!==order)return this.report('Chain changed; choose the junction again.',true);this.act(()=>this.rack.connectRoute(index));}};
    actions.append(cancel,connect);this.dialog.append(title,text,actions);
    if(this.rack.route){const remove=el('button','tl-btn tl-btn-danger','Remove route');remove.onclick=()=>{close();this.act(()=>this.rack.removeRoute());};actions.prepend(remove);}
    if(existing){const show=el('button','tl-btn','Show junction');show.onclick=()=>{close();this.scroller.scrollTo({left:Math.max(0,(this.labelAnchor||0)-this.scroller.clientWidth/2),behavior:'smooth'});};actions.prepend(show);}
    this.dialog.showModal();cancel.focus();
  }
  close(){this.aView.close();this.bView?.close();}
}
