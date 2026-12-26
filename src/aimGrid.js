// Nine-direction aim. Each triangular sector touches the centre, the
// dominant axis and its adjacent corner. The grid is row-major from top left.
export function writeAimGrid(weights, turnDegrees, aimDegrees) {
  const x = Math.min(1, Math.abs(turnDegrees) / 45);
  const y = Math.min(1, Math.abs(aimDegrees) / 90);
  const horizontal = turnDegrees < 0 ? -1 : 1;
  const vertical = aimDegrees < 0 ? -3 : 3;
  weights.fill(0);
  weights[4] = 1 - Math.max(x, y);
  weights[4 + (x > y ? horizontal : vertical)] = Math.abs(x - y);
  weights[4 + horizontal + vertical] = Math.min(x, y);
  return weights;
}
