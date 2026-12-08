// Unit tests for the upload rules (src/lib/files/rules.ts), and checks that
// the lists kept in two places stay the same:
//   * the allowed file types and size limit, in rules.ts and in the bucket
//     settings of migration 20261208001400_files_screens.sql;
//   * the saved-login form limits, in src/components/vault/limits.ts (for the
//     browser) and src/lib/vault/sealing.ts (the server's real check).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  ALLOWED_TYPES, MAX_FILE_BYTES, isStoragePathFor, mimeFor, storagePathFor, uploadProblem,
} from "../src/lib/files/rules";
import { LIMITS, VAULT_TYPES } from "../src/lib/vault/sealing";
import { LIMITS_FOR_FORMS, VAULT_TYPE_LIST } from "../src/components/vault/limits";

const ORG = "a0000000-0000-4000-8000-00000000000a";
const UPLOAD = "d0000000-0000-4000-8000-000000000001";

describe("upload rules", () => {
  it("names the stored type from the file ending, whatever its case", () => {
    expect(mimeFor("Brand notes.PDF")).toBe("application/pdf");
    expect(mimeFor("prices.xlsx")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(mimeFor("areas.csv")).toBe("text/csv");
  });

  it("refuses endings that are not on the list", () => {
    for (const name of ["logo.svg", "setup.exe", "page.html", "script.js", "noending", "archive.tar.gz"]) {
      expect(mimeFor(name), name).toBeNull();
      expect(uploadProblem({ name, size: 10 }), name).toBe("badType");
    }
  });

  it("allows files up to 50 MB, and not empty ones", () => {
    expect(uploadProblem({ name: "a.pdf", size: MAX_FILE_BYTES })).toBeNull();
    expect(uploadProblem({ name: "a.pdf", size: MAX_FILE_BYTES + 1 })).toBe("tooBig");
    expect(uploadProblem({ name: "a.pdf", size: 0 })).toBe("empty");
  });

  it("builds storage paths that start with the org id and that the server accepts back", () => {
    for (const name of ["Brand voice notes.pdf", "../../etc/passwd.txt", "Ünïcødé price list.xlsx", "....pdf", `${"x".repeat(300)}.pdf`]) {
      const path = storagePathFor(ORG, UPLOAD, name);
      expect(path.startsWith(`${ORG}/${UPLOAD}/`), name).toBe(true);
      expect(path.split("/")).toHaveLength(3);
      expect(isStoragePathFor(ORG, path), path).toBe(true);
    }
  });

  it("refuses paths under another org, or of another shape", () => {
    const other = "b0000000-0000-4000-8000-00000000000b";
    expect(isStoragePathFor(ORG, storagePathFor(other, UPLOAD, "a.pdf"))).toBe(false);
    for (const bad of [`${ORG}/a.pdf`, `${ORG}/${UPLOAD}/../a.pdf`, `${ORG}/${UPLOAD}/x/a.pdf`, `${ORG}/${UPLOAD}/`, `x${ORG}/${UPLOAD}/a.pdf`]) {
      expect(isStoragePathFor(ORG, bad), bad).toBe(false);
    }
  });
});

describe("lists kept in two places", () => {
  it("the bucket's size limit and types (migration) match rules.ts", () => {
    const sql = readFileSync(join(__dirname, "../supabase/migrations/20261208001400_files_screens.sql"), "utf8");
    expect(Number(sql.match(/file_size_limit = (\d+)/)?.[1])).toBe(MAX_FILE_BYTES);
    const list = sql.match(/allowed_mime_types = array\[([\s\S]*?)\]/)?.[1] ?? "";
    const inSql = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect(inSql).toEqual([...new Set(Object.values(ALLOWED_TYPES))].sort());
  });

  it("the saved-login form's limits match the server's", () => {
    expect(LIMITS_FOR_FORMS).toEqual(LIMITS);
    expect([...VAULT_TYPE_LIST]).toEqual([...VAULT_TYPES]);
  });
});
