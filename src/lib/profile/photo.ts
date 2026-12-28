// The rules for a person's own name and photo, shared by the form in the
// browser and the action on the server. The database checks them again
// (migration 20261228210000_profile_photos.sql).

export const NAME_MAX = 120;
// The photo is saved as a square of this many pixels: sharp enough for the
// largest place it is shown (80 pixels, doubled for fine screens).
export const PHOTO_SIZE = 192;
const PHOTO_MAX = 90_000;

// A photo is kept as text: "data:image/jpeg;base64," and then the picture's
// bytes written in letters. A real JPEG always starts with "/9j/" there.
export function isPhoto(value: string): boolean {
  return value.length <= PHOTO_MAX && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value);
}

// The address a saved photo is shown from (src/app/api/people/[id]/photo).
// The time it was saved is part of the address, so a new photo gets a new
// address and the browser never keeps showing the old one.
export function photoUrl(userId: string, savedAt: string): string {
  return `/api/people/${userId}/photo?v=${Date.parse(savedAt)}`;
}

// ---- Cropping: which part of a picture becomes the photo ----

type Size = { width: number; height: number };
// zoom: 1 = as much of the picture as fits, 4 = four times closer.
// x and y: the middle of the photo, as a share of the picture (0.5 = halfway).
export type View = { zoom: number; x: number; y: number };
export const ZOOM_MAX = 4;
export const START_VIEW: View = { zoom: 1, x: 0.5, y: 0.5 };

const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
// How wide the cut square is, in the picture's own pixels.
const cutSize = (p: Size, zoom: number) => Math.min(p.width, p.height) / zoom;

// Pulls a view back so the cut square never hangs over the picture's edge.
export function keepInside(p: Size, view: View): View {
  const zoom = between(view.zoom, 1, ZOOM_MAX);
  const half = cutSize(p, zoom) / 2;
  return {
    zoom,
    x: between(view.x, half / p.width, 1 - half / p.width),
    y: between(view.y, half / p.height, 1 - half / p.height),
  };
}

// The view after dragging the picture. right and down say how far it was
// dragged, as a share of the crop box (1 = the whole box). Dragging the
// picture to the right shows more of its left side.
export function drag(p: Size, view: View, right: number, down: number): View {
  const size = cutSize(p, view.zoom);
  return keepInside(p, { ...view, x: view.x - (right * size) / p.width, y: view.y - (down * size) / p.height });
}

// The square to cut out: its top left corner and how wide it is.
export function cutSquare(p: Size, view: View) {
  const v = keepInside(p, view);
  const size = cutSize(p, v.zoom);
  return { x: v.x * p.width - size / 2, y: v.y * p.height - size / 2, size };
}
