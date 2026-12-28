// The rules for a team member's own profile, shared by the form in the
// browser and the action on the server. The database checks them again
// (migration 20261228210000_staff_profile.sql).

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

// The largest square in the middle of a picture: where it starts and how
// wide it is. Used to cut a wide or tall photo to a square.
export function middleSquare(width: number, height: number) {
  const size = Math.min(width, height);
  return { x: (width - size) / 2, y: (height - size) / 2, size };
}
