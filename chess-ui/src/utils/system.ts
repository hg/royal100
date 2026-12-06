export function numCpus(): number {
  return navigator.hardwareConcurrency;
}
