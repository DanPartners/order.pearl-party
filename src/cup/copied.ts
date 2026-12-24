/**
 * Gives the cups in a still copy of a part of the page what the copy lost: a
 * step of the checkout as it fades, or the paid bill as it lifts away. A
 * canvas is copied empty, and a copy has no names, by which a flat cup finds
 * its own colours. Both are put back, so that a drink keeps its cup on the way
 * (DAN-249). Call it once the names are off the copy.
 */
export function keepCups(from: Element, copy: Element): void {
  const drawn = from.querySelectorAll("canvas");
  copy.querySelectorAll("canvas").forEach((canvas, at) => {
    if (drawn[at].width > 0 && drawn[at].height > 0) canvas.getContext("2d")?.drawImage(drawn[at], 0, 0);
  });
  const named = from.querySelectorAll(".cup-picture__still *");
  copy.querySelectorAll(".cup-picture__still *").forEach((part, at) => {
    if (named[at].id) part.id = named[at].id;
  });
}
