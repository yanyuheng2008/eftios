// InventoryScreen / Tasks Panel. Only adjust the fresh copy made by mountPCUI.
// The exported prefab contains the frame, tabs and status art but no runtime list rows.
import { component, rectInParent, bindPCButton, setPCText } from './pcSourceUI.js';
import { sourceText, treeAt } from './pcCharacterUI.js';
import { ensureJournalStyle, showChapters } from './pcStoryJournal.js';

export const TASKS_PART = 'Tasks Panel/TasksPart';
const TYPES = 'QuestTypeGroup', MAIN = 'MainQuestPanel';
const RAIL = 'Chapters/ChaptersList/ViewPort', TITLE = 'ChapterInfo/TitlePanel';
const BODY = 'ChapterInfo/ChapterContent';
const SCROLL = BODY + '/ChapterData/FullChapterTasks/ChapterTasksScroll';
const CONTENT = SCROLL + '/ViewPort/Content', LIST = CONTENT + '/ChapterTasks/MainQuestTasksList';
const TABS = [
  ['story', 'MainQuestToggle', 'UI/MainQuests/TabName', '主线任务'],
  ['side', 'RegularQuestToggle', 'ACTIVE TASKS', '进行中的任务'],
  ['daily', 'DailyQuestsToggle', 'DAILY QUESTS', '行动任务'],
];
const STATUS = { Active: '进行中', Succeeded: '已完成', Failed: '已失败', Unavailable: '未开始' };
const EXTRA = 94;  // reserved under the nine chapters for the independent boarding story

// The six column names are also present on TaskShortInfo. Only Task grows:
// keep the right-hand columns aligned with the header on ultrawide screens.
export function fitQuestColumns(group, width) {
  const spacing = component(group,'HorizontalLayoutGroup').spacing;
  const fixed = group.children.filter(n=>n.name !== 'Task');
  const taken = fixed.reduce((sum,n)=>sum + component(n,'LayoutElement').preferred[0] + spacing, 0);
  component(treeAt(group,'Task'),'LayoutElement').preferred[0] = width - taken;
}

export function prepareQuestPanels(part, data, viewport, selected) {
  ensureJournalStyle();
  const {w, h} = rectInParent(part.rect, viewport.width, viewport.height);
  const types = treeAt(part, TYPES), main = treeAt(part, MAIN), side = treeAt(part, 'SideQuestsPanel');
  const small = matchMedia('(max-height:520px)').matches;
  const tabHeight = small ? 82 : component(types,'LayoutElement').min[1];
  const height = h - tabHeight - component(part, 'VerticalLayoutGroup').spacing;
  // The shared adapter measures static children but does not distribute flexible space.
  component(types, 'LayoutElement').preferred = [w, tabHeight];
  main.rect.size = [w, height];
  side.rect.size = [w, height];
  types.active = true;
  main.active = selected === 'story';
  side.active = !main.active;
  for (const [key, name, locale, fallback] of TABS) {
    const spawner = treeAt(types, name + 'Spawner'), toggle = treeAt(spawner, name);
    const icon = treeAt(toggle, 'Icon'), size = treeAt(toggle, 'SizeLabel'), label = treeAt(size, 'Label');
    const sprite = data.sprites[component(icon, 'Image').sprite], on = selected === key;
    toggle.active = true;
    component(spawner, 'LayoutElement').preferred[1] = tabHeight;
    icon.rect.size = [sprite.w, sprite.h];
    size.rect.size = [0, 0]; // measure the Chinese label, not the exported English sample
    for (const text of [size, label]) {
      sourceText(text, data.locale?.[locale] || fallback);
      if (small) text.comps.find(c => c.text !== undefined).size = 30;
    }
    component(treeAt(toggle, 'Background'), 'Image').color[3] = on ? 1 : 0;
    if (on) {
      label.comps.find(c => c.text !== undefined).color = [0,0,0,255];
      component(icon, 'Image').color = [0,0,0,1];
    }
  }
  if (!main.active) {
    const labels = treeAt(side, 'LabelsPanel');
    fitQuestColumns(labels, rectInParent(labels.rect, w, height).w);
    return;
  }
  const at = path => treeAt(main, path);
  const title = at(TITLE), infoWidth = w - at('Chapters').rect.size[0];
  component(title, 'LayoutElement').preferred[0] = infoWidth;
  component(at(TITLE+'/NamePanel'), 'VerticalLayoutGroup').forceExpand[0] = 1;
  // No chapter artwork or history text is bound: never show the mask as a white
  // image, preview copy, empty expand controls, or the serialized scrollbar handles.
  for (const path of [TITLE+'/NamePanel/TitleMask', BODY+'/History', 'Chapters/ChaptersList/Vertical Scrollbar',
    SCROLL+'/SectionExpandHeader', SCROLL+'/Vertical Scrollbar', CONTENT+'/ChapterTasks/OptionalQuestTasksList']) {
    at(path).active = false;
  }
  for (const [key, label] of Object.entries(STATUS)) {
    const status = at(TITLE+'/Status/'+key+'/StatusName');
    status.rect.size = at(TITLE+'/Status/'+key).rect.size.slice();
    sourceText(status, label);
    if (small) component(status,'TextMeshProUGUI').size = 21;
  }
  sourceText(at(TITLE+'/NamePanel/Title'), '');
  sourceText(at(TITLE+'/NamePanel/StoryTitle'), '');
  sourceText(at(LIST+'/MainTasksCaption'), '主要目标');
  if (small) {
    for (const path of [TITLE+'/NamePanel/StoryTitle', LIST+'/MainTasksCaption']) {
      component(at(path), 'TextMeshProUGUI').size = 22;
    }
  }
  const rail = at(RAIL);
  rail.rect.size[1] = height - 2 - EXTRA;
  at(SCROLL+'/ViewPort').rect.size = [infoWidth, height - title.rect.size[1]];
}

export function bindQuestTabs(v, current, change) {
  const base = TASKS_PART + '/' + TYPES;
  const tabs = v.get(base).el;
  tabs.classList.add('pc-task-types');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', '任务类型');
  for (const [key, name] of TABS) {
    const host = v.get(base+'/'+name+'Spawner');
    const label = v.get(base+'/'+name+'Spawner/'+name+'/SizeLabel/Label').text.textContent;
    bindPCButton(host, () => { if (current !== key) change(key); }, label);
    host.el.dataset.taskType = key;
    host.el.setAttribute('aria-pressed', String(current === key));
  }
}

export function renderPCJournal(v, profile, view, actions) {
  const at = path => v.get(TASKS_PART+'/'+MAIN+(path ? '/'+path : ''));
  const root = at('').el, rail = at('Chapters').el;
  const list = at(RAIL+'/Content/Chapters').el, detail = at(CONTENT).el;
  const tasks = at(LIST+'/TaskListContainer').el, caption = at(LIST+'/MainTasksCaption').el;
  root.classList.add('pc-story');
  rail.classList.add('pc-story-rail');
  rail.style.setProperty('--extra-height', EXTRA+'px');
  // The serialized ContentSizeFitters measured empty lists. Use the native
  // scroll windows, letting the actual rows (including confirmation buttons) size the content.
  for (const el of [at(RAIL+'/Content').el, list, detail]) {
    Object.assign(el.style, {left:'0',top:'0',width:'100%',height:'100%'});
  }
  const [left,right,top,bottom] = component(at(CONTENT+'/ChapterTasks').source, 'VerticalLayoutGroup').padding;
  const gutter = component(at(CONTENT).source, 'HorizontalLayoutGroup').padding[1];
  detail.style.padding = [top, right+gutter, bottom, left].map(n=>n+'px').join(' ');
  for (const el of [at(CONTENT+'/ChapterTasks').el, at(LIST).el, tasks]) {
    Object.assign(el.style, {position:'relative',left:'0',top:'0',width:'auto',height:'auto'});
  }
  caption.style.position = 'relative';
  const gap = component(at(LIST).source, 'VerticalLayoutGroup').spacing;
  root.style.setProperty('--task-gap', gap+'px');
  const title = document.createElement('h2');
  at(TITLE+'/NamePanel/Title').text.replaceChildren(title);
  const topShadow = at(SCROLL+'/TopTasksShadow').el, bottomShadow = at(SCROLL+'/BottomTasksShadow').el;
  function shadows() {
    topShadow.hidden = detail.scrollTop < 1;
    bottomShadow.hidden = detail.scrollTop + detail.clientHeight >= detail.scrollHeight - 1;
  }
  detail.addEventListener('scroll', shadows);
  function heading(chapter, text) {
    setPCText(at(TITLE+'/NamePanel/StoryTitle'), text);
    title.textContent = chapter.name;
    const state = chapter.complete ? 'Succeeded' : chapter.active ? 'Active' : 'Unavailable';
    for (const key of Object.keys(STATUS)) at(TITLE+'/Status/'+key).el.hidden = key !== state;
    caption.hidden = !chapter.steps.length;
  }
  showChapters({root, rail, list, detail, tasks, heading, shadows}, profile, view, actions);
}
