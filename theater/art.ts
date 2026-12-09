// Jellyfin's artwork for the views: an item's backdrop with its title
// logo laid over a darkened foot (the hero a now-playing card or an
// idle popover leads with), an episode's still, a poster. A view's
// `image` takes data urls only, so each picture is fetched once
// (`imageData`) and the hero is one SVG holding both pictures.
import { imageData } from "@zcag/pal";
import { conf } from "./http.ts";
import type { JfItem } from "./jellyfin.ts";

const url = (id: string, type: string, q: string) => `${conf("jellyfin").url}/Items/${id}/Images/${type}?${q}`;

/** The item's own backdrop, else its series' (an episode's). */
export function backdropUrl(it: JfItem): string | undefined {
  const id = it.BackdropImageTags?.length ? it.Id : it.ParentBackdropItemId ?? it.SeriesId;
  return id && url(id, "Backdrop/0", "maxWidth=800&quality=60");
}
/** The title logo (a transparent picture of the name), the item's or its series'. */
export function logoUrl(it: JfItem): string | undefined {
  const id = it.ImageTags?.Logo ? it.Id : it.ParentLogoItemId ?? it.SeriesId;
  return id && url(id, "Logo", "maxWidth=360&quality=80");
}
/** An episode's still (its own primary picture is a frame of it), else the series' or the item's landscape thumb. */
export function stillUrl(it: JfItem, w = 240): string | undefined {
  if (it.Type === "Episode" && it.ImageTags?.Primary) return url(it.Id, "Primary", `maxWidth=${w}&quality=70&tag=${it.ImageTags.Primary}`);
  if (it.ImageTags?.Thumb) return url(it.Id, "Thumb", `maxWidth=${w}&quality=70`);
  const id = it.ParentThumbItemId ?? it.SeriesId;
  return id ? url(id, "Thumb", `maxWidth=${w}&quality=70`) : backdropUrl(it);
}

const svgUrl = (svg: string) => `data:image/svg+xml,${svg.replace(/%/g, "%25").replace(/#/g, "%23")}`;

/**
 * The hero: the backdrop filling `w` by `h`, darkened towards its foot, the
 * title logo at the bottom left; without a backdrop the poster blurred
 * behind itself. Undefined when the item has no picture at all.
 */
export async function hero(it: JfItem, poster: string | undefined, w: number, h: number): Promise<string | undefined> {
  const bu = backdropUrl(it), lu = logoUrl(it), key = `${bu}|${lu}|${poster}|${w}|${h}`;
  if (heroes.has(key)) return heroes.get(key);
  const [bg, logo, front] = await Promise.all([bu && imageData(bu), lu && imageData(lu), poster && imageData(poster)]);
  if (heroes.size >= HEROES_KEPT) heroes.delete(heroes.keys().next().value!);
  heroes.set(key, compose(bg, logo, front, w, h));
  return heroes.get(key);
}

const HEROES_KEPT = 24;
const heroes = new Map<string, string | undefined>();

function compose(bg: string | undefined, logo: string | undefined, front: string | undefined, w: number, h: number): string | undefined {
  if (!bg && !front) return;
  const pad = Math.round(h * 0.09), lw = Math.round(w * 0.46), lh = Math.round(h * 0.3);
  const layers = bg
    ? `<image href='${bg}' width='${w}' height='${h}' preserveAspectRatio='xMidYMid slice'/>`
    : `<image href='${front}' x='-20' y='-20' width='${w + 40}' height='${h + 40}' preserveAspectRatio='xMidYMid slice' filter='url(#b)'/>`
      + `<image href='${front}' x='${w - pad - h * 0.56}' y='${pad * 0.6}' width='${h * 0.56}' height='${h - pad * 1.2}' preserveAspectRatio='xMidYMid meet'/>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}' width='${w * 2}' height='${h * 2}'>`
    + `<defs><linearGradient id='s' x1='0' y1='0' x2='0' y2='1'><stop offset='.3' stop-color='#000' stop-opacity='0'/><stop offset='1' stop-color='#000' stop-opacity='.78'/></linearGradient>`
    + `<linearGradient id='l' x1='0' y1='0' x2='1' y2='0'><stop offset='0' stop-color='#000' stop-opacity='.35'/><stop offset='.6' stop-color='#000' stop-opacity='0'/></linearGradient>`
    + `<filter id='b'><feGaussianBlur stdDeviation='14'/></filter></defs>`
    + layers
    + `<rect width='${w}' height='${h}' fill='url(#s)'/><rect width='${w}' height='${h}' fill='url(#l)'/>`
    + (logo ? `<image href='${logo}' x='${pad}' y='${h - pad - lh}' width='${lw}' height='${lh}' preserveAspectRatio='xMinYMax meet'/>` : "")
    + `</svg>`;
  return svgUrl(svg);
}
