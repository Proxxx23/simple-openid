import { get } from './http';
import { Provider } from './index';
import { AxiosHeaders } from 'axios';

type ParsedService = {
  priority: number,
  type: string,
};

type Service = Partial<{
  uri: string,
}> & ParsedService;

// These run on documents from remote servers. Excluding "<" and ">" keeps them linear:
// wildcards here let a few kilobytes block the event loop for seconds.
const SERVICE_TAG = /<Service(\s[^<>]*)?>/;
const TYPE_ELEMENT = /<Type(?:\s[^<>]*)?>([^<]*)<\/Type\s*>/g;
const URI_ELEMENT = /<URI(?:\s[^<>]*)?>([^<]*)<\/URI\s*>/;

export const parseXrdsData = (rawData: string): Service[] => {
  const services: Service[] = [];

  // The last chunk is what follows the last closing tag
  for (const chunk of rawData.split('</Service>').slice(0, -1)) {
    const serviceTag = SERVICE_TAG.exec(chunk);
    if (!serviceTag) {
      continue;
    }

    const service = chunk.slice(serviceTag.index + serviceTag[0].length);
    const svcs: Service[] = [];

    const priorityMatch = /\spriority="([^"]*)"/.exec(serviceTag[1] ?? '');
    let priority = 0;
    if (priorityMatch) {
      const parsed = parseInt(priorityMatch[1], 10);
      priority = Number.isNaN(parsed) ? 0 : parsed;
    }

    for (const typeMatch of service.matchAll(TYPE_ELEMENT)) {
      svcs.push(
        {
          priority: priority,
          type: typeMatch[1].trim()
        }
      );
    }

    if (svcs.length === 0) {
      continue;
    }

    const uriMatch = URI_ELEMENT.exec(service);
    if (!uriMatch) {
      continue;
    }

    for (const srv of svcs) {
      srv.uri = uriMatch[1].trim();
    }

    services.push(...svcs);
  }

  services.sort((a, b) => a.priority < b.priority
    ? -1
    : (a.priority === b.priority ? 0 : 1));

  return services;
};

const retrieveProvidersFromXrds = async (xrdsData: string): Promise<Provider[] | undefined> => {
  const services = parseXrdsData(xrdsData);
  if (services.length === 0) {
    return undefined;
  }

  const providers: Provider[] = [];
  for (const srv of services) {
    providers.push(
      {
        endpoint: srv.uri,
        version: 'http://specs.openid.net/auth/2.0',
      }
    );
  }

  return providers;
};

export const resolveXri = async (xriUrl: string): Promise<Provider[] | undefined> => {
  const { data, status, headers } = await get(xriUrl);
  if (!data || status !== 200) {
    throw new Error(`Could not resolve XRI from URL: ${xriUrl}`);
  }

  const rawContentType = headers?.['content-type'];
  const contentType = normalizeHeaderValue(rawContentType);
  if (!contentType) {
    throw new Error(`Could not resolve XRI from URL: ${xriUrl} due to missing content-type header.`);
  }

  if (!contentType.toLowerCase().includes('application/xrds+xml')) {
    throw new Error(
        `Could not resolve XRI: ${xriUrl} due to invalid content-type header. Content type: ${contentType}. Expected: application/xrds+xml.`
    );
  }

  return await retrieveProvidersFromXrds(data);
};

const normalizeHeaderValue = (value: unknown): string => {
  if (value == null) {
    return '';
  }

  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (Array.isArray(value)) {
    return value.join(';');
  }

  if (value instanceof AxiosHeaders) {
    return value.toString();
  }

  return String(value);
};
