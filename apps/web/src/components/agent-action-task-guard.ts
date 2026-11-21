export function claimInFlight(inFlight: { value: boolean }): boolean {
  if (inFlight.value) return false;
  inFlight.value = true;
  return true;
}
