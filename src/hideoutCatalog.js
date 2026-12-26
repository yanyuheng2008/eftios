// Shared recipe index. Keep it independent of quest and production execution
// so either can be the first module loaded by a save migration or a test.
export const HIDEOUT = { areas: [], byType: {}, recipes: [], byId: {}, byArea: {}, scav: [], settings: {}, skills: {}, text: {}, ready: false };
