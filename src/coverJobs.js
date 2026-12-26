// 部署时预建大型场景的视线/碰撞 BVH。模型是只读的；查询不用等预建，
// ShotWorld 仍可随时就地生成任意一棵树，后台结果绝不覆盖先完成的版本。
import { pool } from './workpool.js';
import { MOBILE } from './platform.js';

export async function warmCoverTrees(world, mesh, workers = pool, mobile = MOBILE) {
  const { models } = world, generation = mesh?.loading;
  const current = () => mesh?.loading === generation; // MeshWorld.sleep() 换掉旧 loading 集合
  // 至少给散落物摆放、解包等留一个线程。低配机/线程失效沿用分帧预建。
  const ready = workers.ready ? workers.list.filter(w => w.ready).length : 0;
  const lanes = Math.min(mobile ? 1 : 2, ready + workers.held - 1);
  const limit = (mobile ? 512 : 1024) * 1024;
  let next = 0, fallback = lanes < 1;

  async function lane() {
    while (current() && !fallback && next < models.length) {
      if (!workers.ready) { fallback = true; return; }
      // 模型的顶点/索引原本就在同一份连续的 FSHP 文件内。只切当前小块，
      // transfer 的是副本，不分离主线程数据，也不复制几十 MB 的整张地图。
      const first = next, source = models[first].points.buffer;
      const start = models[first].points.byteOffset - 8, offsets = [], ids = [];
      let end = start;
      while (next < models.length && next - first < 128) {
        const m = models[next], stop = m.idx.byteOffset + m.idx.byteLength;
        if (stop - start > limit || m.points.buffer !== source || m.points.byteOffset - 8 < end) break;
        if (!m.bvh) { offsets.push(m.points.byteOffset - 8 - start); ids.push(next); }
        end = stop;
        next++;
      }
      if (next === first) { fallback = true; return; } // 超大单模型不突破内存限额
      if (!offsets.length) continue;
      const shapes = source.slice(start, end);
      const trees = await workers.run('trees', { shapes, offsets }, [shapes], () => null);
      if (!current()) return;
      if (!trees) { fallback = true; return; }
      for (const [i, tree] of trees) models[ids[i]].bvh ||= tree;
    }
  }

  if (!fallback) {
    const run = () => lane().catch(() => { fallback = true; });
    await Promise.all(Array.from({ length: lanes }, run));
  }
  if (fallback) {
    while (current() && world.prebuild(6)) await new Promise(done => setTimeout(done, 4));
  }
}
