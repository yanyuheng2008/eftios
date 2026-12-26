// 商人 / 技能 / 任务入口：都走 PC 版原界面（pcTraderView / pcSkillsView / pcTasksView）。
import { openPCSkills } from './pcSkillsView.js';
import { openPCTrading } from './pcTraderView.js';
import { openPCTasks } from './pcTasksView.js';

export function openTrading(p, tab, save, close, market) {
  if (tab === 'skills') return openPCSkills(p, save, close);
  if (tab === 'tasks') return openPCTasks(p, save, close);
  return openPCTrading(p, tab, save, close, market);
}
