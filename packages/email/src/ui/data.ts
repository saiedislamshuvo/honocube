/**
 * Data layer for the email plugin screens, wired to the plugin's real
 * HTTP routes. Screens stay controlled (props in, callbacks out); pass
 * these functions as the callbacks, e.g.
 * `onSaveRule={client.saveRule}`. The host owns auth/tenant headers via
 * the shared ApiClient from @honocube/core.
 */
import type { ApiClient } from "@honocube/core";

import type { EmailTemplate, RenderedEmail } from "../index.js";

export function createEmailClient(client: ApiClient) {
  return {
    /** GET /email-templates — feeds EmailTemplatesManager `templates`. */
    async listTemplates(category?: string): Promise<EmailTemplate[]> {
      const res = await client.get<EmailTemplate[]>("/email-templates", category ? { category } : undefined);
      return res.data ?? [];
    },
    /** POST /email-templates (server upserts) — matches `onSaveTemplate`/`onSave`. */
    async saveTemplate(template: EmailTemplate): Promise<EmailTemplate> {
      const res = await client.post<EmailTemplate>("/email-templates", template);
      return res.data;
    },
    /** DELETE /email-templates/:id — matches `onDeleteTemplate`. */
    async deleteTemplate(templateId: string): Promise<void> {
      await client.delete(`/email-templates/${encodeURIComponent(templateId)}`);
    },
    /** POST /email-templates/:id/render */
    async renderTemplate(id: string, data: Record<string, unknown> = {}): Promise<RenderedEmail> {
      const res = await client.post<RenderedEmail>(`/email-templates/${encodeURIComponent(id)}/render`, { data });
      return res.data;
    },
    /**
     * POST /email-templates/:id/send — real send through the plugin's
     * sender/jobs. The editor's `onSendTest(to, rendered)` has no
     * template id, so bind this with the saved template's id:
     * `onSendTest={(to) => client.sendTest(template.id, to)}`.
     * Unsaved templates cannot be test-sent; the server renders the
     * stored template, not the editor draft.
     */
    async sendTest(templateId: string, to: string, data: Record<string, unknown> = {}): Promise<void> {
      await client.post(`/email-templates/${encodeURIComponent(templateId)}/send`, { to, data });
    },
  };
}
export type EmailClient = ReturnType<typeof createEmailClient>;
