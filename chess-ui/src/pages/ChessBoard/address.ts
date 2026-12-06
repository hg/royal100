export function cloneAddressRows(container: HTMLElement) {
  const ranks = container.querySelector("coords.side");
  const files = container.querySelector("coords.bottom");

  if (ranks && files) {
    const left = ranks.cloneNode(true) as Element;
    const top = files.cloneNode(true) as Element;
    left.classList.add("ranks-left");
    top.classList.add("files-top");
    container.append(left, top);
  }
}
