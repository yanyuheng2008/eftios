// Opening a chapter is read-only. Only the lobby supplies a commit callback.
import { storyJournal } from './story.js';
import {TICKET_ID,ticketOffer,confirmTicket,ticketReplacements} from './ticketStory.js';
import {MAZE_ID,mazeOffer,confirmMaze} from './mazeStory.js';
import {BOREAS_ID,boreasJournal,boreasOffer,confirmBoreas} from './boreasStory.js';
import {investigationControls,confirmInvestigation} from './investigations.js';

const node = (parent, tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  parent.append(el);
  return el;
};
const number = n => String(n).padStart(2, '0');
const stateOf = c => c.complete ? '已完成' : c.active ? '进行中' : '未开始';

export function ensureJournalStyle() {
  let css = document.querySelector('link[data-story-journal]');
  if (!css) {
    css = document.createElement('link');
    css.dataset.storyJournal = '';
    css.rel = 'stylesheet';
    css.href = new URL('./pcStoryJournal.css', import.meta.url).href;
    document.head.append(css);
  }
  return css;
}
// The phone raid inventory uses actual device pixels, not the character canvas.
export function renderJournal(host, profile, view) {
  const root = node(host, 'div', 'pc-story');
  const rail = node(root, 'div', 'pc-story-rail');
  const list = node(rail, 'div');
  const detail = node(root, 'article');
  const kicker = node(detail, 'div', 'pc-story-kicker');
  const title = node(detail, 'h2');
  const tasks = node(detail, 'div');
  function heading(chapter, text) {
    kicker.textContent = text;
    node(kicker, 'span', '', stateOf(chapter));
    title.textContent = chapter.name;
  }
  showChapters({root, rail, list, detail, tasks, heading}, profile, view);
}

// One read-only chapter model for both layouts. Only lobby callers supply actions.
export function showChapters({root, rail, list, detail, tasks, heading, shadows}, profile, view, actions = null) {
  const css = ensureJournalStyle();
  const { chapters, activeId } = storyJournal(profile);
  const boarding = boreasJournal(profile);
  const selected = view.id === BOREAS_ID ? boarding :
    chapters.find(c => c.id === view.id) || chapters.find(c => c.id === activeId) || chapters[0];
  list.classList.add('pc-grid-scroll');
  list.dataset.pcScroll = 'story-chapters';
  detail.classList.add('pc-grid-scroll', 'pc-story-detail');
  detail.dataset.pcScroll = 'story-detail';
  detail.setAttribute('aria-live', 'polite');
  detail.tabIndex = 0;
  function chapterButton(parent, chapter, label) {
    const extra = chapter === boarding;
    const b = node(parent, 'button', extra ? 'pc-story-extra' : '');
    b.type = 'button';
    b.dataset[extra ? 'sideStory' : 'chapter'] = chapter.id;
    b.dataset.state = chapter.complete ? 'done' : chapter.active ? 'active' : 'locked';
    b.setAttribute('aria-label', label+' '+chapter.name+' · '+stateOf(chapter));
    node(b, 'span', 'pc-story-index', label);
    node(b, 'span', 'pc-story-name', extra ? '破冰船' : chapter.name);
    b.onclick = () => { show(chapter); locateStep(); };
    return b;
  }
  chapters.forEach((chapter, i) => chapterButton(list, chapter, number(i+1)));
  const side = chapterButton(rail, boarding, '外传');
  function locateStep() {
    const target = detail.querySelector('[aria-current=step]');
    if (target) {
      const windowBox = detail.getBoundingClientRect(), row = target.getBoundingClientRect();
      if (row.bottom > windowBox.bottom || row.top < windowBox.top) {
        const scale = windowBox.height / detail.offsetHeight;
        detail.scrollTop += (row.top - windowBox.top - Math.max(0, (windowBox.height - row.height) / 2)) / scale;
      }
    }
    shadows?.();
  }
  function show(chapter) {
    view.id = chapter.id;
    side.setAttribute('aria-pressed', String(chapter === boarding));
    for (const b of list.children) b.setAttribute('aria-pressed', String(b.dataset.chapter === chapter.id));
    tasks.replaceChildren();
    heading(chapter, chapter === boarding ? '外传' : '第 ' + (chapters.indexOf(chapter) + 1) + ' 章');
    detail.scrollTop = 0;
    const controls = actions?.save ? investigationControls(profile,chapter.id) : [];
    if (chapter.steps.length) {
      const steps = node(tasks, 'ol');
      const current = chapter.active && chapter.steps.find(step => !step.done);
      for (const step of chapter.steps) {
        const row = node(steps, 'li');
        row.dataset.done = String(step.done);
        if (step === current) row.setAttribute('aria-current', 'step');
        const box = node(row, 'span', 'pc-story-check');
        box.setAttribute('role', 'img');
        box.setAttribute('aria-label', step.done ? '已完成' : '未完成');
        node(row, 'div', '', step.text);
        if(step===current){
          const action=controls.find(a=>a.id===step.id);
          if(action)chapterControls(row.lastChild,profile,action,actions,confirmInvestigation);
        }
        if(step===current&&chapter.id===MAZE_ID&&actions?.save){
          const offer=mazeOffer(profile);
          if(offer&&offer.id===step.id)chapterControls(row.lastChild,profile,offer,actions,confirmMaze);
        }
        if(step===current&&chapter===boarding&&actions?.save){
          const offer=boreasOffer(profile,'journal');
          if(offer&&offer.id===step.id)chapterControls(row.lastChild,profile,offer,actions,confirmBoreas);
        }
        if(step===current&&chapter.id===TICKET_ID&&actions?.save){
          const offer=ticketOffer(profile,'journal');
          if(offer&&offer.id===step.id)chapterControls(row.lastChild,profile,offer,actions);
        }
      }
    } else {
      // A branch cannot supply its objectives until the player has made the prior choice.
      // Show only the prerequisite here; never add guide text to a populated objective list.
      const empty = node(tasks, 'div', 'pc-story-empty');
      if (!chapter.active && !chapter.complete && chapter.hint) {
        node(empty, 'strong', '', '开启条件');
        node(empty, 'p', '', chapter.hint);
      } else {
        node(empty, 'p', '', chapter.complete ? '本章已完成。' : '本章暂无可显示的目标。');
      }
    }
    if(chapter.id===TICKET_ID&&actions?.save){
      for(const offer of ticketReplacements(profile))chapterControls(tasks,profile,offer,actions);
    }
    for(const offer of controls){
      if(offer.key)chapterControls(tasks,profile,offer,actions,confirmInvestigation);
    }
  }
  if (selected) {
    show(selected);
    function position() {
      if (!root.isConnected || view.id !== selected.id) return;
      const row = list.children[chapters.indexOf(selected)];
      list.scrollTop = view.listTop ?? (row? Math.max(0, row.offsetTop + row.offsetHeight - list.clientHeight):0);
      if (view.detailTop != null) { detail.scrollTop = view.detailTop; shadows?.(); }
      else locateStep();
    }
    if (css.sheet) position();
    else css.addEventListener('load', position, { once:true });
  }
}

function chapterControls(host,p,offer,actions,confirm=confirmTicket){
  const panel=node(host,'section','pc-chapter-controls');
  panel.dataset.chapterOffer=offer.id;
  node(panel,'p','',offer.detail);
  const status=node(panel,'p','',offer.reason);
  status.setAttribute('role','alert');
  if(offer.reason){
    if(offer.readyAt>Date.now()){
      const update=()=>{
        if(!panel.isConnected)return;
        const left=offer.readyAt-Date.now();
        if(left<=0){actions.refresh();return;}
        status.textContent=(offer.waitLabel||'猎人仍在准备')+'，剩余 '+Math.ceil(left/1000)+' 秒。';
        setTimeout(update,Math.min(left,1000));
      };
      setTimeout(update,Math.min(offer.readyAt-Date.now(),1000));
    }
    return;
  }
  const choices=node(panel,'div');
  let busy=false;
  const button=(text,action,callback)=>{
    const b=node(choices,'button','',text);
    b.type='button';b.dataset.chapterAction=action;b.onclick=callback;
  };
  const show=()=>{
    choices.replaceChildren();status.textContent='';
    for(const [id,label] of offer.choices)button(label,id,()=>{
      if(busy||!panel.isConnected)return;
      choices.replaceChildren();
      button('取消','cancel',show);
      button('确认 · '+label,'commit',()=>{
        if(busy||!panel.isConnected)return;
        busy=true;
        let result;
        try{result=confirm(p,'journal',offer.id,id,actions.save);}
        catch(e){console.error('主线操作中断',e);}
        if(result){actions.refresh();return;}
        busy=false;status.textContent='尚未提交，请检查仓库空间和存档后重试。';
      });
      choices.scrollIntoView({block:'nearest'});
    });
  };
  show();
}
