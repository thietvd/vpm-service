import type {
  EmailTemplateDto,
  ReprocessEmailsInput,
  SetEmailTemplateModeInput,
  UpdateEmailTemplateInput,
} from '@vpm/shared';
import type { Http } from '../http.js';

function templatePath(id: number): string {
  return `/emails/templates/${encodeURIComponent(String(id))}`;
}

export function listEmailTemplates(http: Http, signal?: AbortSignal): Promise<EmailTemplateDto[]> {
  return http.request<EmailTemplateDto[]>(
    'GET',
    '/emails/templates',
    signal ? { signal } : undefined,
  );
}

export function getEmailTemplate(
  http: Http,
  id: number,
  signal?: AbortSignal,
): Promise<EmailTemplateDto> {
  return http.request<EmailTemplateDto>('GET', templatePath(id), signal ? { signal } : undefined);
}

export function updateEmailTemplate(
  http: Http,
  id: number,
  input: UpdateEmailTemplateInput,
): Promise<EmailTemplateDto> {
  return http.request<EmailTemplateDto>('PUT', templatePath(id), { body: input });
}

export function setEmailTemplateMode(
  http: Http,
  id: number,
  input: SetEmailTemplateModeInput,
): Promise<EmailTemplateDto> {
  return http.request<EmailTemplateDto>('PUT', `${templatePath(id)}/mode`, { body: input });
}

/** Queues the mails of the template received on the days `from` to `to`. */
export function reprocessTemplateEmails(
  http: Http,
  id: number,
  input: ReprocessEmailsInput,
): Promise<{ queued: number }> {
  return http.request<{ queued: number }>('POST', `${templatePath(id)}/reprocess`, { body: input });
}
