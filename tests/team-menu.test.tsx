// The team portal's side menu and avatar menu:
//   * the everyday pages sit in four groups, and a group with nothing in it
//     for this person leaves out its heading;
//   * the pages about yourself are NOT in the side menu, but the quick search
//     can still find them;
//   * the remembered "keep the menu open" choice;
//   * the rules for a profile photo.
import { type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";

// The page that is open while the menu is drawn.
vi.mock("next/navigation", () => ({ usePathname: () => "/team/leads/abc" }));

import { ITEMS, TeamNav, useNavEntries, type NavShow } from "@/components/team/nav";
import { parsePinned, pinnedFromCookies } from "@/lib/team/menu-pin";
import { START_VIEW, cutSquare, drag, isPhoto, keepInside, photoUrl } from "@/lib/profile/photo";

const ALL: NavShow = { audit: true, viewAs: true, templates: true, ai: true, affiliates: true, retention: true };
const NONE: NavShow = { audit: false, viewAs: false, templates: false, ai: false, affiliates: false, retention: false };

const render = (node: ReactNode) =>
  renderToString(<NextIntlClientProvider locale="en" messages={messages} timeZone="America/New_York">{node}</NextIntlClientProvider>);
// The side menu's links, in order.
const links = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

describe("side menu", () => {
  it("lists the everyday pages in four groups", () => {
    const html = render(<TeamNav show={ALL} heldSessions={0} />);
    expect(links(html)).toEqual([
      "/team", "/team/dashboard",
      "/team/leads", "/team/pipeline", "/team/calendar", "/team/quotes",
      "/team/clients", "/team/messages", "/team/orders", "/team/new-work", "/team/billing",
      "/team/templates", "/team/content", "/team/ai", "/team/affiliates",
    ]);
    for (const heading of ["Overview", "Sales", "Clients", "Tools"]) expect(html).toContain(`>${heading}</span>`);
    expect(html).not.toMatch(/style="/);
  });

  it("leaves out a heading when this person gets nothing under it", () => {
    const html = render(<TeamNav show={NONE} heldSessions={0} />);
    expect(html).toContain(">Sales</span>");
    expect(html).not.toContain(">Tools</span>");
  });

  it("marks the open page only, and shows the waiting numbers", () => {
    const html = render(<TeamNav show={ALL} heldSessions={3} unreadMessages={12} />);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*href="\/team\/leads"/);
    expect(html).toContain(">3</span>");
    expect(html).toContain(">12</span>");
  });
});

describe("pages moved out of the side menu", () => {
  // Writes out what useNavEntries gives, as the quick search would get it.
  const Names = ({ show }: { show: NavShow }) => <p>{useNavEntries(show).map((e) => e.label).join("|")}</p>;

  it("stay findable, with a name each", () => {
    const html = render(<Names show={ALL} />);
    for (const name of ["Profile", "Settings", "Team settings", "Notification settings", "Language", "View as client", "Audit log", "Data retention"]) {
      expect(html).toContain(name);
    }
  });

  it("still follow the person's permissions", () => {
    const html = render(<Names show={NONE} />);
    for (const name of ["View as client", "Audit log", "Data retention"]) expect(html).not.toContain(name);
  });

  it("no address is listed twice", () => {
    expect(new Set(ITEMS.map((i) => i.href)).size).toBe(ITEMS.length);
  });
});

describe("keep the menu open", () => {
  it("is on until someone folds the menu away", () => {
    expect(parsePinned(undefined)).toBe(true);
    expect(parsePinned("something odd")).toBe(true);
    expect(parsePinned("rail")).toBe(false);
  });
  it("is found among the browser's other cookies", () => {
    expect(pinnedFromCookies("theme=dark; team_menu=rail; locale=en")).toBe(false);
    expect(pinnedFromCookies("theme=dark; team_menu=pinned")).toBe(true);
    expect(pinnedFromCookies("not_team_menu=rail")).toBe(true);
  });
});

describe("profile photo", () => {
  it("accepts a small JPEG written as text, and nothing else", () => {
    expect(isPhoto("data:image/jpeg;base64,/9j/4AAQSkZJRg==")).toBe(true);
    expect(isPhoto("data:image/svg+xml;base64,/9j/4AAQ")).toBe(false);
    expect(isPhoto("data:image/jpeg;base64,PHN2Zz4=")).toBe(false);
    expect(isPhoto("https://example.com/me.jpg")).toBe(false);
    expect(isPhoto(`data:image/jpeg;base64,/9j/${"A".repeat(90_000)}`)).toBe(false);
  });
  it("gets a new address when a new photo is saved", () => {
    expect(photoUrl("u1", "2026-12-28T20:00:00Z")).not.toBe(photoUrl("u1", "2026-12-28T20:00:01Z"));
  });
});

describe("placing a photo in the circle", () => {
  const wide = { width: 400, height: 200 };
  it("starts with the largest square out of the middle", () => {
    expect(cutSquare(wide, START_VIEW)).toEqual({ x: 100, y: 0, size: 200 });
    expect(cutSquare({ width: 200, height: 300 }, START_VIEW)).toEqual({ x: 0, y: 50, size: 200 });
  });
  it("zooming in cuts a smaller square around the same middle", () => {
    expect(cutSquare(wide, { ...START_VIEW, zoom: 2 })).toEqual({ x: 150, y: 50, size: 100 });
  });
  it("dragging the picture right shows more of its left side", () => {
    expect(cutSquare(wide, drag(wide, START_VIEW, 0.25, 0))).toEqual({ x: 50, y: 0, size: 200 });
  });
  it("never leaves the picture, however far it is dragged or zoomed", () => {
    expect(cutSquare(wide, drag(wide, START_VIEW, 9, 9))).toEqual({ x: 0, y: 0, size: 200 });
    expect(cutSquare(wide, drag(wide, START_VIEW, -9, -9))).toEqual({ x: 200, y: 0, size: 200 });
    // Zooming back out in a corner pulls the square back inside.
    expect(keepInside(wide, { zoom: 1, x: 1, y: 1 })).toEqual({ zoom: 1, x: 0.75, y: 0.5 });
    expect(keepInside(wide, { zoom: 99, x: 0.5, y: 0.5 }).zoom).toBe(4);
  });
});
