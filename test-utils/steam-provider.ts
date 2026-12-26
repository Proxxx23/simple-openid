import axios from 'axios';
import * as crypto from 'crypto';

export const STEAM_LOGIN_URL = 'https://steamcommunity.com/openid/login';
export const STEAM_ID_URL = 'https://steamcommunity.com/openid/id/76561197994695284';

const SECRET = crypto.randomBytes(32);

const sign = (params: URLSearchParams): string => {
  const signedFields = (params.get('openid.signed') ?? '').split(',');
  const payload = signedFields.map(field => `${field}:${params.get('openid.' + field)}\n`).join('');

  return crypto.createHmac('sha1', SECRET).update(payload).digest('base64');
};

export const createNonce = (date = new Date()): string =>
  date.toISOString().replace(/\.\d+Z$/, 'Z') + crypto.randomBytes(8).toString('base64');

/** Builds the parameters Steam appends to the return URL, signed by the fake provider. */
export const signedParams = (returnUrl: string, overrides: Record<string, string> = {}): URLSearchParams => {
  const params = new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'id_res',
    'openid.op_endpoint': STEAM_LOGIN_URL,
    'openid.claimed_id': STEAM_ID_URL,
    'openid.identity': STEAM_ID_URL,
    'openid.return_to': returnUrl,
    'openid.response_nonce': createNonce(),
    'openid.assoc_handle': '1234567890',
    'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
    ...overrides,
  });
  params.set('openid.sig', sign(params));

  return params;
};

/** Answers check_authentication like Steam does: is_valid:true only for what signedParams() signed. */
export const mockSteamProvider = () =>
  jest.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const params = new URLSearchParams(String(body));
    const isValid = url === STEAM_LOGIN_URL
      && params.get('openid.mode') === 'check_authentication'
      && params.get('openid.sig') === sign(params);

    return { status: 200, data: `ns:http://specs.openid.net/auth/2.0\nis_valid:${isValid}\n` };
  });
