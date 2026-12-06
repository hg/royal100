const secondsInMinute = 60;
const secondsInHour = secondsInMinute * 60;

export function formatTimeInput(seconds: number): string {
  const hours = Math.floor(seconds / secondsInHour);
  const minutes = Math.floor(seconds / secondsInMinute) % 60;
  return [hours, minutes, seconds % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function parseTimeInput(value: string): number | undefined {
  if (!value) {
    return undefined;
  }
  const [hours, minutes, seconds = 0] = value.split(":").map(Number);
  return hours * secondsInHour + minutes * secondsInMinute + seconds;
}

export function secToMs(sec: number): number {
  return sec * 1000;
}

export function formatTime(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / secondsInHour);
  const minutes = Math.floor(seconds / secondsInMinute) % 60;
  const parts = hours ? [hours, minutes, seconds % 60] : [minutes, seconds % 60];
  return parts.map((part) => String(part).padStart(2, "0")).join(":");
}
