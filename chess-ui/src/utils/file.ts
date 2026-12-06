export function saveFile(data: BlobPart) {
  const now = new Date();
  const pad = (part: number) => String(part).padStart(2, "0");
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(pad).join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("-");
  const blob = new Blob([data]);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${date}_${time}.royal100`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}
