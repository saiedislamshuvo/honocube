import { describe, expect, it, vi } from "vitest";
import type { DispatchedNotification } from "@honocube/contracts";
import { createNotificationEmailChannel } from "../src/notification.js";
import { createMemoryEmailTemplateStore } from "../src/store.js";

const dispatched = (
  overrides: Partial<DispatchedNotification> = {}
): DispatchedNotification => ({
  id: "d1",
  ruleId: "r1",
  channel: { type: "email" },
  recipient: { id: "user-1", email: "one@example.com" },
  title: "Big order",
  body: "Total <500>",
  severity: "warning",
  resource: "orders",
  recordId: "9",
  event: {
    resource: "orders",
    type: "create",
    data: { id: 9, total: 500 },
  } as DispatchedNotification["event"],
  dispatchedAt: Date.now(),
  tenantId: "__single__",
  ...overrides,
});

const template = {
  id: "order-alert",
  name: "Order alert",
  category: "transactional" as const,
  subject: "Order {{id}} total {{total}}",
  bodyHtml: "<p>{{title}}: {{body}}</p>",
  bodyText: "{{title}}: {{body}}",
  active: true,
  tenantId: "tenant-a",
};

describe("notification email channel", () => {
  it("requires a sender or jobs at creation", () => {
    expect(() => createNotificationEmailChannel({})).toThrow(
      /sender.*jobs|jobs.*sender/i
    );
  });

  it("sends title/body inline when no email template is named", async () => {
    const send = vi.fn(async () => undefined);
    const channel = createNotificationEmailChannel({ sender: { send } });
    await channel(dispatched());
    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0]![0] as any;
    expect(message.to).toBe("one@example.com");
    expect(message.subject).toBe("Big order");
    expect(message.text).toBe("Total <500>");
    // Body is escaped in the HTML part, never injected raw.
    expect(message.html).toContain("Total &lt;500&gt;");
  });

  it("renders the named email template tenant-scoped", async () => {
    const send = vi.fn(async () => undefined);
    const channel = createNotificationEmailChannel({
      store: createMemoryEmailTemplateStore([template as any]),
      sender: { send },
      tenancy: { mode: "multi" },
    });
    await channel(
      dispatched({
        tenantId: "tenant-a",
        channel: { type: "email", emailTemplateId: "order-alert" },
      })
    );
    const message = send.mock.calls[0]![0] as any;
    expect(message.subject).toBe("Order 9 total 500");
    expect(message.text).toContain("Big order");

    // Another tenant's template is absent: loud, never sent.
    await expect(
      channel(
        dispatched({
          tenantId: "tenant-b",
          channel: { type: "email", emailTemplateId: "order-alert" },
        })
      )
    ).rejects.toThrow(/not found/i);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("fails loud without a recipient email or a tenant in multi mode", async () => {
    const send = vi.fn(async () => undefined);
    const single = createNotificationEmailChannel({ sender: { send } });
    await expect(
      single(dispatched({ recipient: { id: "user-1" } }))
    ).rejects.toThrow(/no email/i);

    const multi = createNotificationEmailChannel({
      sender: { send },
      tenancy: { mode: "multi" },
    });
    await expect(
      multi(dispatched({ tenantId: undefined }))
    ).rejects.toThrow(/tenant/i);
    expect(send).not.toHaveBeenCalled();
  });

  it("enqueues through jobs with a notification idempotency key", async () => {
    const enqueue = vi.fn(async () => ({ id: "job-1", deduplicated: false }));
    const channel = createNotificationEmailChannel({
      jobs: { enqueue } as any,
    });
    await channel(dispatched());
    expect(enqueue).toHaveBeenCalledTimes(1);
    const options = enqueue.mock.calls[0]![2] as any;
    expect(options.idempotencyKey).toBe("notification:d1");
  });
});
