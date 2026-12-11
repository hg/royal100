export function saveFile(data: BlobPart, savedAt: Date, fileName?: string) {
  const pad = (part: number) => String(part).padStart(2, "0");
  const date = [savedAt.getFullYear(), savedAt.getMonth() + 1, savedAt.getDate()].map(pad).join("-");
  const time = [savedAt.getHours(), savedAt.getMinutes(), savedAt.getSeconds()].map(pad).join("-");
  const blob = new Blob([data], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName ?? `${date}_${time}.royal100`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}
