import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/config/factory.js";
import { createTestDb, posts } from "../fixtures/db.js";

describe("Unexpected HTTP errors stay internal (issue #324)", () => {
  it("does not expose driver/SQL integration error details to the client", async () => {
    const { adapter } = await createTestDb();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const app = createApp({ adapter, logger });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
      // afterFetch triggers an unexpected error with SQL/schema-like details.
      hooks: {
        afterFetch: () => {
          throw new Error('SELECT * from posts where secret = "credential"; Duplicate column foo on users.secret_table');
        },
      },
    });

    const response = await resource.request("/");
    expect(response.status).toBe(500);
    const body: any = await response.json();
    expect(body).toEqual({
      success: false,
      error: { code: "INTERNAL_ERROR", message: "Internal Server Error" },
    });
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(JSON.stringify(body)).not.toContain("secret_table");
    expect(JSON.stringify(body)).not.toContain("Duplicate column");
    // The detailed internal error is retained server-side for diagnosis.
    expect(logger.error).toHaveBeenCalledWith("Internal Error:", expect.any(Error));
  });

  it("preserves explicit not-found envelopes", async () => {
    const { adapter } = await createTestDb();
    const app = createApp({ adapter });
    const resource = app.defineResource({ public: true, name: "posts",
      table: posts,
      validator: z.object({ title: z.string() }),
    });

    const response = await resource.request("/nonexistent");
    expect(response.status).toBe(404);
    const body: any = await response.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("NOT_FOUND");
  });
});
