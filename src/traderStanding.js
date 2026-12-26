// Non-shop trader account. Original ID/DTO fields: TestTradersSettings and the
// shipped BigProfile / BigProfile2 TextAssets (1.0.6.5.46221).
// Their standing is 0.297 / 0.474: use native units, not the shops' integer ×100 rep.
// Missing accounts start at zero, locked; never infer/replay past quest penalties.
// No BTR standing clamp is supplied by those tables. Preserve finite signed values
// instead of borrowing Fence's [-7,6] or ordinary shops' [0,6] bounds.
export const BTR_DRIVER = '656f0f98d80a697f855d34b1';
export const LIGHTKEEPER = '638f541a29ffd1183d187f57';
const nonnegative = n => Number.isFinite(n) && n >= 0 ? n : 0;
function serviceAccount(row) {
  return {
    unlocked: row?.unlocked === true,
    loyaltyLevel: Math.floor(nonnegative(row?.loyaltyLevel)),
    salesSum: nonnegative(row?.salesSum),
    standing: Number.isFinite(row?.standing) ? row.standing : 0,
    nextResupply: nonnegative(row?.nextResupply),
    disabled: row?.disabled === true,
    dialogueAvailable: row?.dialogueAvailable === true,
  };
}
export function serviceTradersFrom(data) {
  const out = { [BTR_DRIVER]: serviceAccount(data?.[BTR_DRIVER]) };
  if (data?.[LIGHTKEEPER]) out[LIGHTKEEPER] = serviceAccount(data[LIGHTKEEPER]);
  return out;
}
export function applyServiceStanding(career, id, delta) {
  if (!career || (id !== BTR_DRIVER && id !== LIGHTKEEPER) || !Number.isFinite(delta)) return false;
  const accounts = serviceTradersFrom(career.serviceTraders), row = accounts[id] ??= serviceAccount();
  const next = row.standing + delta;
  if (!Number.isFinite(next)) return false;
  row.standing = next;
  career.serviceTraders = accounts;
  return true;
}
