import axios from 'axios';
import { SteamOpenIdClient } from '../src/index';
import { mockSteamProvider, signedParams, STEAM_ID_URL } from '../test-utils/steam-provider';

const RETURN_URL = 'https://app.example/return';
const validate = (params: URLSearchParams | string) =>
  new SteamOpenIdClient().validateResponse(`${RETURN_URL}?${params}`, RETURN_URL);

describe('Signature verification', () => {
  afterEach(() => jest.restoreAllMocks());

  it('Approves a response confirmed by Steam', async () => {
    mockSteamProvider();

    await expect(validate(signedParams(RETURN_URL))).resolves.toStrictEqual({
      authenticated: true,
      claimedIdentifier: STEAM_ID_URL,
    });
  });

  it('Rejects a forged signature', async () => {
    mockSteamProvider();
    const params = signedParams(RETURN_URL);
    params.set('openid.sig', 'forged');

    await expect(validate(params)).rejects.toThrow('Steam did not confirm the response signature.');
  });

  it('Rejects a forged signature when asking the real Steam', async () => {
    await expect(validate(signedParams(RETURN_URL))).rejects.toThrow('Steam did not confirm the response signature.');
  });

  it('Rejects claimed_id changed after signing', async () => {
    mockSteamProvider();
    const params = signedParams(RETURN_URL);
    params.set('openid.claimed_id', 'https://steamcommunity.com/openid/id/76561198000000001');

    await expect(validate(params)).rejects.toThrow('Steam did not confirm the response signature.');
  });

  it('Rejects the response if Steam cannot be asked', async () => {
    jest.spyOn(axios, 'post').mockRejectedValue(new Error('timeout'));

    await expect(validate(signedParams(RETURN_URL))).rejects.toThrow('timeout');
  });

  it('Rejects a response signed for another site with our return_to prepended', async () => {
    mockSteamProvider();
    const stolen = signedParams('https://evil.example/return');

    await expect(validate(`openid.return_to=${encodeURIComponent(RETURN_URL)}&${stolen}`))
      .rejects
      .toThrow('Duplicated OpenID parameter: openid.return_to');
  });

  it('Rejects a response that does not sign claimed_id', async () => {
    mockSteamProvider();
    const params = signedParams(RETURN_URL, {
      'openid.signed': 'op_endpoint,identity,return_to,response_nonce,assoc_handle',
    });

    await expect(validate(params)).rejects.toThrow('Response does not sign required field: claimed_id');
  });

  it('Rejects a response from another provider', async () => {
    mockSteamProvider();
    const params = signedParams(RETURN_URL, { 'openid.op_endpoint': 'https://evil.example/login' });

    await expect(validate(params)).rejects.toThrow('Response does not come from Steam.');
  });

  it.each([
    'https://evil.example/openid/id/76561197994695284',
    'https://steamcommunity.com.evil.example/openid/id/76561197994695284',
    'http://127.0.0.1/admin',
    STEAM_ID_URL + '#fragment',
  ])('Rejects claimed_id %s without requesting it', async claimedId => {
    mockSteamProvider();
    const get = jest.spyOn(axios, 'get');
    const params = signedParams(RETURN_URL, { 'openid.claimed_id': claimedId, 'openid.identity': claimedId });

    await expect(validate(params)).rejects.toThrow('Claimed identifier is not a Steam ID.');
    expect(get).not.toHaveBeenCalled();
  });

  it('Rejects a response without id_res mode', async () => {
    mockSteamProvider();
    const params = signedParams(RETURN_URL);
    params.delete('openid.mode');

    await expect(validate(params)).rejects.toThrow('Unexpected openid.mode.');
  });

  it('Requires a nonce regardless of the declared namespace', async () => {
    mockSteamProvider();
    const params = signedParams(RETURN_URL, { 'openid.ns': 'http://openid.net/signon/1.1' });
    params.delete('openid.response_nonce');

    await expect(validate(params)).rejects.toThrow('Missing response nonce.');
  });
});
